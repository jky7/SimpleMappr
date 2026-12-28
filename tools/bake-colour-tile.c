/*
 * Fast multi-threaded colour-relief tile compositor for SimpleMappr.
 *
 * Composites pairs of 256x256 NASA GIBS ASTER GDEM greyscale JPEG and
 * 8-bit palette elevation-index PNG tiles into 256x256 RGBA PNG tiles using
 * soft-light (85%) + multiply (25%) blending, matching
 * SimpleMappr\DetailedRelief::bakeColourTileBytes() pixel-for-pixel.
 *
 * Pure stdin -> stdout binary transform; touches no files, env vars, or network.
 *
 * Wire format (big-endian uint32):
 *   Request:
 *     [4]   "SMBK"
 *     [1]   version (1)
 *     [1]   threads (0 = auto, 1..4)
 *     [2]   reserved (0, 0)
 *     [4]   count (0..256)
 *     [1024] tint_rgba[256][4]
 *     repeat count times:
 *       [4] grey_len  (1..262144)
 *       [4] index_len (1..262144)
 *       [grey_len]  grey JPEG bytes
 *       [index_len] index PNG bytes
 *   Response (in input order, count entries):
 *     [4] status (0 = ok, 1 = error)
 *     [4] png_len
 *     [png_len] RGBA PNG bytes (only when status == 0)
 */
#define _POSIX_C_SOURCE 200809L

#include <errno.h>
#include <math.h>
#include <png.h>
#include <pthread.h>
#include <setjmp.h>
#include <stdatomic.h>
#include <stdint.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <unistd.h>
#include <jpeglib.h>

#define TILE_DIM 256
#define TILE_PIXELS (TILE_DIM * TILE_DIM)
#define MAX_TILE_BYTES 262144u
#define MAX_BATCH 256u
#define MAX_THREADS 4u

typedef struct {
    const uint8_t *data;
    size_t len;
    size_t pos;
} mem_reader_t;

typedef struct {
    uint8_t *data;
    size_t len;
    size_t cap;
    size_t max_len;
    int overflow;
} mem_writer_t;

typedef struct {
    struct jpeg_error_mgr pub;
    jmp_buf env;
} jpeg_err_ctx_t;

typedef struct {
    uint8_t *grey;
    uint32_t grey_len;
    uint8_t *index;
    uint32_t index_len;
    uint8_t *out;
    uint32_t out_len;
    uint32_t status;
} job_t;

static uint8_t g_tint[256][4];
static uint8_t g_lut[256][256][4];
static uint8_t *g_blank_png = NULL;
static size_t g_blank_png_len = 0;

static job_t *g_jobs = NULL;
static uint32_t g_count = 0;
static atomic_uint g_next_job = 0;

static int read_exact(void *buf, size_t n) {
    uint8_t *p = (uint8_t *)buf;
    size_t got = 0;
    while (got < n) {
        size_t r = fread(p + got, 1, n - got, stdin);
        if (r == 0) {
            return -1;
        }
        got += r;
    }
    return 0;
}

static int write_exact(const void *buf, size_t n) {
    const uint8_t *p = (const uint8_t *)buf;
    size_t sent = 0;
    while (sent < n) {
        size_t w = fwrite(p + sent, 1, n - sent, stdout);
        if (w == 0) {
            return -1;
        }
        sent += w;
    }
    return 0;
}

static uint32_t read_be32(const uint8_t b[4]) {
    return ((uint32_t)b[0] << 24) | ((uint32_t)b[1] << 16) | ((uint32_t)b[2] << 8) | (uint32_t)b[3];
}

static void write_be32(uint8_t b[4], uint32_t v) {
    b[0] = (uint8_t)((v >> 24) & 0xffu);
    b[1] = (uint8_t)((v >> 16) & 0xffu);
    b[2] = (uint8_t)((v >> 8) & 0xffu);
    b[3] = (uint8_t)(v & 0xffu);
}

static void build_lut(void) {
    for (int idx = 0; idx < 256; idx++) {
        uint8_t tr = g_tint[idx][0];
        uint8_t tg = g_tint[idx][1];
        uint8_t tb = g_tint[idx][2];
        uint8_t ta = g_tint[idx][3];
        if (ta == 0) {
            memset(g_lut[idx], 0, sizeof(g_lut[idx]));
            continue;
        }
        uint8_t tc[3] = {tr, tg, tb};
        for (int g = 0; g < 256; g++) {
            double s = (double)g / 255.0;
            for (int ch = 0; ch < 3; ch++) {
                double d = (double)tc[ch] / 255.0;
                double sl;
                if (s <= 0.5) {
                    sl = d - (1.0 - 2.0 * s) * d * (1.0 - d);
                } else {
                    double dd = (d <= 0.25) ? (((16.0 * d - 12.0) * d + 4.0) * d) : sqrt(d);
                    sl = d + (2.0 * s - 1.0) * (dd - d);
                }
                double b1 = d * 0.15 + sl * 0.85;
                double b2 = b1 * 0.75 + (b1 * s) * 0.25;
                long long v = llround(b2 * 255.0);
                if (v < 0) v = 0;
                else if (v > 255) v = 255;
                g_lut[idx][g][ch] = (uint8_t)v;
            }
            g_lut[idx][g][3] = 255;
        }
    }
}

static void png_mem_read(png_structp png_ptr, png_bytep out, png_size_t count) {
    mem_reader_t *r = (mem_reader_t *)png_get_io_ptr(png_ptr);
    if (count > r->len - r->pos) {
        png_error(png_ptr, "unexpected EOF");
    }
    memcpy(out, r->data + r->pos, count);
    r->pos += count;
}

static void png_mem_write(png_structp png_ptr, png_bytep data, png_size_t length) {
    mem_writer_t *w = (mem_writer_t *)png_get_io_ptr(png_ptr);
    if (length > w->max_len || w->len > w->max_len - length) {
        w->overflow = 1;
        png_error(png_ptr, "PNG exceeds maximum size");
    }
    size_t needed = w->len + length;
    if (needed > w->cap) {
        size_t new_cap = w->cap ? w->cap : 65536u;
        while (new_cap < needed) {
            new_cap *= 2u;
        }
        if (new_cap > w->max_len) {
            new_cap = w->max_len;
        }
        uint8_t *next = (uint8_t *)realloc(w->data, new_cap);
        if (!next) {
            png_error(png_ptr, "out of memory");
        }
        w->data = next;
        w->cap = new_cap;
    }
    memcpy(w->data + w->len, data, length);
    w->len += length;
}

static void png_mem_flush(png_structp png_ptr) {
    (void)png_ptr;
}

static void png_silent_warn(png_structp png_ptr, png_const_charp msg) {
    (void)png_ptr;
    (void)msg;
}

static int decode_index_png(const uint8_t *bytes, size_t len, uint8_t out_idx[TILE_PIXELS]) {
    if (len < 8 || png_sig_cmp(bytes, 0, 8) != 0) {
        return -1;
    }
    png_structp png_ptr = png_create_read_struct(PNG_LIBPNG_VER_STRING, NULL, NULL, png_silent_warn);
    if (!png_ptr) {
        return -1;
    }
    png_infop info_ptr = png_create_info_struct(png_ptr);
    if (!info_ptr) {
        png_destroy_read_struct(&png_ptr, NULL, NULL);
        return -1;
    }
    if (setjmp(png_jmpbuf(png_ptr))) {
        png_destroy_read_struct(&png_ptr, &info_ptr, NULL);
        return -1;
    }
    mem_reader_t reader = {bytes, len, 0};
    png_set_read_fn(png_ptr, &reader, png_mem_read);
    png_read_info(png_ptr, info_ptr);

    png_uint_32 width = 0, height = 0;
    int bit_depth = 0, color_type = 0;
    png_get_IHDR(png_ptr, info_ptr, &width, &height, &bit_depth, &color_type, NULL, NULL, NULL);
    if (width != TILE_DIM || height != TILE_DIM || color_type != PNG_COLOR_TYPE_PALETTE || bit_depth > 8) {
        png_destroy_read_struct(&png_ptr, &info_ptr, NULL);
        return -1;
    }
    if (bit_depth < 8) {
        png_set_packing(png_ptr);
    }
    png_set_interlace_handling(png_ptr);
    png_read_update_info(png_ptr, info_ptr);
    if (png_get_rowbytes(png_ptr, info_ptr) != TILE_DIM) {
        png_destroy_read_struct(&png_ptr, &info_ptr, NULL);
        return -1;
    }
    png_bytep rows[TILE_DIM];
    for (int y = 0; y < TILE_DIM; y++) {
        rows[y] = out_idx + (size_t)y * TILE_DIM;
    }
    png_read_image(png_ptr, rows);
    png_read_end(png_ptr, NULL);
    png_destroy_read_struct(&png_ptr, &info_ptr, NULL);
    return 0;
}

static int encode_rgba_png(const uint8_t rgba[TILE_PIXELS * 4], int level, int filters, uint8_t **out_buf, size_t *out_len) {
    png_structp png_ptr = png_create_write_struct(PNG_LIBPNG_VER_STRING, NULL, NULL, png_silent_warn);
    if (!png_ptr) {
        return -1;
    }
    png_infop info_ptr = png_create_info_struct(png_ptr);
    if (!info_ptr) {
        png_destroy_write_struct(&png_ptr, NULL);
        return -1;
    }
    mem_writer_t writer = {NULL, 0, 0, MAX_TILE_BYTES, 0};
    if (setjmp(png_jmpbuf(png_ptr))) {
        png_destroy_write_struct(&png_ptr, &info_ptr);
        free(writer.data);
        return writer.overflow ? -2 : -1;
    }
    png_set_write_fn(png_ptr, &writer, png_mem_write, png_mem_flush);
    png_set_compression_level(png_ptr, level);
    png_set_filter(png_ptr, 0, filters);
    png_set_IHDR(
        png_ptr,
        info_ptr,
        TILE_DIM,
        TILE_DIM,
        8,
        PNG_COLOR_TYPE_RGBA,
        PNG_INTERLACE_NONE,
        PNG_COMPRESSION_TYPE_DEFAULT,
        PNG_FILTER_TYPE_DEFAULT
    );
    png_write_info(png_ptr, info_ptr);
    png_bytep rows[TILE_DIM];
    for (int y = 0; y < TILE_DIM; y++) {
        rows[y] = (png_bytep)(rgba + (size_t)y * TILE_DIM * 4);
    }
    png_write_image(png_ptr, rows);
    png_write_end(png_ptr, NULL);
    png_destroy_write_struct(&png_ptr, &info_ptr);
    *out_buf = writer.data;
    *out_len = writer.len;
    return 0;
}

static void jpeg_err_exit(j_common_ptr cinfo) {
    jpeg_err_ctx_t *ctx = (jpeg_err_ctx_t *)cinfo->err;
    longjmp(ctx->env, 1);
}

static void jpeg_silent_msg(j_common_ptr cinfo) {
    (void)cinfo;
}

static int composite_jpeg_and_index(
    const uint8_t *grey_bytes,
    size_t grey_len,
    const uint8_t idx_pixels[TILE_PIXELS],
    uint8_t rgba[TILE_PIXELS * 4]
) {
    struct jpeg_decompress_struct cinfo;
    jpeg_err_ctx_t jerr;
    memset(&cinfo, 0, sizeof(cinfo));
    cinfo.err = jpeg_std_error(&jerr.pub);
    jerr.pub.error_exit = jpeg_err_exit;
    jerr.pub.output_message = jpeg_silent_msg;

    if (setjmp(jerr.env)) {
        jpeg_destroy_decompress(&cinfo);
        return -1;
    }
    jpeg_create_decompress(&cinfo);
    jpeg_mem_src(&cinfo, grey_bytes, (unsigned long)grey_len);
    if (jpeg_read_header(&cinfo, TRUE) != JPEG_HEADER_OK) {
        jpeg_destroy_decompress(&cinfo);
        return -1;
    }
    if (cinfo.image_width != TILE_DIM || cinfo.image_height != TILE_DIM) {
        jpeg_destroy_decompress(&cinfo);
        return -1;
    }
    /* Match PHP GD's JCS_RGB decode so blue channel (offset +2) matches imagecolorat() & 0xff. */
    cinfo.out_color_space = JCS_RGB;
    jpeg_start_decompress(&cinfo);
    if (cinfo.output_width != TILE_DIM || cinfo.output_height != TILE_DIM || cinfo.output_components != 3) {
        jpeg_destroy_decompress(&cinfo);
        return -1;
    }

    uint8_t rgb_row[TILE_DIM * 3];
    JSAMPROW row_ptr = rgb_row;
    while (cinfo.output_scanline < TILE_DIM) {
        JDIMENSION y = cinfo.output_scanline;
        jpeg_read_scanlines(&cinfo, &row_ptr, 1);
        const uint8_t *idx_row = idx_pixels + (size_t)y * TILE_DIM;
        uint8_t *dst = rgba + (size_t)y * TILE_DIM * 4;
        for (int x = 0; x < TILE_DIM; x++) {
            uint8_t g = rgb_row[x * 3 + 2];
            const uint8_t *px = g_lut[idx_row[x]][g];
            dst[x * 4 + 0] = px[0];
            dst[x * 4 + 1] = px[1];
            dst[x * 4 + 2] = px[2];
            dst[x * 4 + 3] = px[3];
        }
    }
    jpeg_finish_decompress(&cinfo);
    jpeg_destroy_decompress(&cinfo);
    return 0;
}

static void process_job(job_t *job) {
    uint8_t idx_pixels[TILE_PIXELS];
    if (decode_index_png(job->index, job->index_len, idx_pixels) != 0) {
        job->status = 1;
        return;
    }

    /* Fast path for all-zero blank ocean tiles (matches DetailedRelief::bakeColourTileBytes). */
    int all_zero = (g_tint[0][3] == 0);
    if (all_zero) {
        for (size_t i = 0; i < TILE_PIXELS; i++) {
            if (idx_pixels[i] != 0) {
                all_zero = 0;
                break;
            }
        }
    }
    if (all_zero) {
        uint8_t *copy = (uint8_t *)malloc(g_blank_png_len);
        if (!copy) {
            job->status = 1;
            return;
        }
        memcpy(copy, g_blank_png, g_blank_png_len);
        job->out = copy;
        job->out_len = (uint32_t)g_blank_png_len;
        job->status = 0;
        return;
    }

    uint8_t *rgba = (uint8_t *)malloc(TILE_PIXELS * 4);
    if (!rgba) {
        job->status = 1;
        return;
    }
    if (composite_jpeg_and_index(job->grey, job->grey_len, idx_pixels, rgba) != 0) {
        free(rgba);
        job->status = 1;
        return;
    }

    uint8_t *png_buf = NULL;
    size_t png_len = 0;
    int rc = encode_rgba_png(rgba, 3, PNG_FILTER_SUB, &png_buf, &png_len);
    if (rc == -2) {
        rc = encode_rgba_png(rgba, 9, PNG_ALL_FILTERS, &png_buf, &png_len);
    }
    free(rgba);
    if (rc != 0 || png_len == 0 || png_len > MAX_TILE_BYTES) {
        free(png_buf);
        job->status = 1;
        return;
    }
    job->out = png_buf;
    job->out_len = (uint32_t)png_len;
    job->status = 0;
}

static void *worker_main(void *arg) {
    (void)arg;
    for (;;) {
        uint32_t i = atomic_fetch_add(&g_next_job, 1);
        if (i >= g_count) {
            break;
        }
        process_job(&g_jobs[i]);
    }
    return NULL;
}

int main(void) {
    uint8_t hdr[12];
    if (read_exact(hdr, sizeof(hdr)) != 0) {
        return 1;
    }
    if (memcmp(hdr, "SMBK", 4) != 0 || hdr[4] != 1) {
        return 1;
    }
    uint8_t req_threads = hdr[5];
    uint32_t count = read_be32(hdr + 8);
    if (count > MAX_BATCH) {
        return 1;
    }
    if (read_exact(g_tint, sizeof(g_tint)) != 0) {
        return 1;
    }

    build_lut();

    /* Pre-encode the single transparent blank tile once. */
    uint8_t *zeros = (uint8_t *)calloc(TILE_PIXELS * 4, 1);
    if (!zeros) {
        return 1;
    }
    if (encode_rgba_png(zeros, 6, PNG_FILTER_NONE, &g_blank_png, &g_blank_png_len) != 0) {
        free(zeros);
        return 1;
    }
    free(zeros);

    if (count == 0) {
        free(g_blank_png);
        return 0;
    }

    g_jobs = (job_t *)calloc(count, sizeof(job_t));
    if (!g_jobs) {
        free(g_blank_png);
        return 1;
    }
    g_count = count;

    for (uint32_t i = 0; i < count; i++) {
        uint8_t lens[8];
        if (read_exact(lens, sizeof(lens)) != 0) {
            return 1;
        }
        uint32_t glen = read_be32(lens);
        uint32_t ilen = read_be32(lens + 4);
        if (glen == 0 || glen > MAX_TILE_BYTES || ilen == 0 || ilen > MAX_TILE_BYTES) {
            return 1;
        }
        g_jobs[i].grey = (uint8_t *)malloc(glen);
        g_jobs[i].index = (uint8_t *)malloc(ilen);
        if (!g_jobs[i].grey || !g_jobs[i].index) {
            return 1;
        }
        g_jobs[i].grey_len = glen;
        g_jobs[i].index_len = ilen;
        g_jobs[i].status = 1;
        if (read_exact(g_jobs[i].grey, glen) != 0 || read_exact(g_jobs[i].index, ilen) != 0) {
            return 1;
        }
    }

    long cpus = sysconf(_SC_NPROCESSORS_ONLN);
    uint32_t nthreads = (req_threads > 0 && req_threads <= MAX_THREADS)
        ? (uint32_t)req_threads
        : (uint32_t)((cpus > 1) ? ((cpus > (long)MAX_THREADS) ? MAX_THREADS : cpus) : 1);
    if (nthreads > count) {
        nthreads = count;
    }

    if (nthreads <= 1) {
        worker_main(NULL);
    } else {
        pthread_t threads[MAX_THREADS];
        uint32_t spawned = 0;
        for (uint32_t t = 0; t < nthreads; t++) {
            if (pthread_create(&threads[t], NULL, worker_main, NULL) == 0) {
                spawned++;
            } else {
                break;
            }
        }
        if (spawned == 0) {
            worker_main(NULL);
        } else {
            for (uint32_t t = 0; t < spawned; t++) {
                pthread_join(threads[t], NULL);
            }
        }
    }

    int rc = 0;
    for (uint32_t i = 0; i < count; i++) {
        uint8_t rhdr[8];
        write_be32(rhdr, g_jobs[i].status);
        write_be32(rhdr + 4, g_jobs[i].status == 0 ? g_jobs[i].out_len : 0u);
        if (write_exact(rhdr, sizeof(rhdr)) != 0) {
            rc = 1;
            break;
        }
        if (g_jobs[i].status == 0 && g_jobs[i].out_len > 0) {
            if (write_exact(g_jobs[i].out, g_jobs[i].out_len) != 0) {
                rc = 1;
                break;
            }
        }
    }
    fflush(stdout);

    for (uint32_t i = 0; i < count; i++) {
        free(g_jobs[i].grey);
        free(g_jobs[i].index);
        free(g_jobs[i].out);
    }
    free(g_jobs);
    free(g_blank_png);
    return rc;
}
