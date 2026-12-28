/*
 * Fast streaming PNG -> 4:4:4 JPEG encoder for interactive raster map previews.
 *
 * Reads a non-interlaced PNG from stdin row-by-row and writes a baseline JPEG
 * with 4:4:4 chroma (no subsampling: 1x1 on all three channels) to stdout so
 * thin 1px coastlines, borders and text over relief imagery stay sharp while
 * shrinking preview payloads ~5-6x and avoiding slow PNG zlib compression.
 *
 * Pure stdin -> stdout binary transform; touches no files, env vars, or network.
 *
 * Usage: simplemappr-encode-preview [quality]
 *   quality: integer 60..100 (default 92)
 */
#define _POSIX_C_SOURCE 200809L

#include <errno.h>
#include <limits.h>
#include <png.h>
#include <setjmp.h>
#include <stdint.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <jpeglib.h>

#define MAX_DIM 5000u
#define MAX_PIXELS 25000000ull
#define MAX_INPUT_BYTES (80u * 1024u * 1024u)
#define DEFAULT_QUALITY 92
#define MIN_QUALITY 60
#define MAX_QUALITY 100
#define IO_BUF_SIZE 65536u

typedef struct {
    FILE *fp;
    size_t bytes_read;
} bounded_reader_t;

typedef struct {
    struct jpeg_error_mgr pub;
    jmp_buf env;
} jpeg_err_ctx_t;

typedef struct {
    png_structp png_ptr;
    png_infop info_ptr;
    struct jpeg_compress_struct cinfo;
    jpeg_err_ctx_t jerr;
    uint8_t *row;
    int jpeg_created;
    int quality;
} encode_ctx_t;

static void png_silent_warn(png_structp png_ptr, png_const_charp msg) {
    (void)png_ptr;
    (void)msg;
}

static void png_bounded_read(png_structp png_ptr, png_bytep out, png_size_t count) {
    bounded_reader_t *r = (bounded_reader_t *)png_get_io_ptr(png_ptr);
    if (count > MAX_INPUT_BYTES || r->bytes_read > MAX_INPUT_BYTES - count) {
        png_error(png_ptr, "input exceeds maximum size");
    }
    size_t got = 0;
    while (got < count) {
        size_t n = fread(out + got, 1, count - got, r->fp);
        if (n == 0) {
            png_error(png_ptr, "unexpected EOF");
        }
        got += n;
    }
    r->bytes_read += got;
}

static void jpeg_err_exit(j_common_ptr cinfo) {
    jpeg_err_ctx_t *ctx = (jpeg_err_ctx_t *)cinfo->err;
    longjmp(ctx->env, 1);
}

static void jpeg_silent_msg(j_common_ptr cinfo) {
    (void)cinfo;
}

static void cleanup_ctx(encode_ctx_t *ctx) {
    if (ctx->jpeg_created) {
        jpeg_destroy_compress(&ctx->cinfo);
        ctx->jpeg_created = 0;
    }
    if (ctx->png_ptr) {
        png_destroy_read_struct(&ctx->png_ptr, ctx->info_ptr ? &ctx->info_ptr : NULL, NULL);
        ctx->png_ptr = NULL;
        ctx->info_ptr = NULL;
    }
    free(ctx->row);
    ctx->row = NULL;
}

static int parse_quality(int argc, char **argv, int *out_quality) {
    if (argc == 1) {
        *out_quality = DEFAULT_QUALITY;
        return 0;
    }
    if (argc != 2 || argv[1][0] == '\0') {
        return -1;
    }
    errno = 0;
    char *end = NULL;
    long val = strtol(argv[1], &end, 10);
    if (errno != 0 || end == argv[1] || *end != '\0' || val < MIN_QUALITY || val > MAX_QUALITY) {
        return -1;
    }
    *out_quality = (int)val;
    return 0;
}

int main(int argc, char **argv) {
    int quality = DEFAULT_QUALITY;
    if (parse_quality(argc, argv, &quality) != 0) {
        return 2;
    }

    static char in_buf[IO_BUF_SIZE];
    static char out_buf[IO_BUF_SIZE];
    setvbuf(stdin, in_buf, _IOFBF, sizeof(in_buf));
    setvbuf(stdout, out_buf, _IOFBF, sizeof(out_buf));

    uint8_t sig[8];
    if (fread(sig, 1, sizeof(sig), stdin) != sizeof(sig) || png_sig_cmp(sig, 0, sizeof(sig)) != 0) {
        return 1;
    }

    encode_ctx_t ctx;
    memset(&ctx, 0, sizeof(ctx));
    ctx.quality = quality;

    ctx.png_ptr = png_create_read_struct(PNG_LIBPNG_VER_STRING, NULL, NULL, png_silent_warn);
    if (!ctx.png_ptr) {
        return 1;
    }
    ctx.info_ptr = png_create_info_struct(ctx.png_ptr);
    if (!ctx.info_ptr) {
        cleanup_ctx(&ctx);
        return 1;
    }

    if (setjmp(png_jmpbuf(ctx.png_ptr))) {
        cleanup_ctx(&ctx);
        return 1;
    }

    bounded_reader_t reader = {stdin, sizeof(sig)};
    png_set_read_fn(ctx.png_ptr, &reader, png_bounded_read);
    png_set_sig_bytes(ctx.png_ptr, (int)sizeof(sig));
    png_set_user_limits(ctx.png_ptr, MAX_DIM, MAX_DIM);
    png_read_info(ctx.png_ptr, ctx.info_ptr);

    png_uint_32 width = 0, height = 0;
    int bit_depth = 0, color_type = 0, interlace_type = 0;
    png_get_IHDR(ctx.png_ptr, ctx.info_ptr, &width, &height, &bit_depth, &color_type, &interlace_type, NULL, NULL);

    if (width < 1u || width > MAX_DIM || height < 1u || height > MAX_DIM
        || (uint64_t)width * (uint64_t)height > MAX_PIXELS
        || interlace_type != PNG_INTERLACE_NONE) {
        cleanup_ctx(&ctx);
        return 1;
    }

    if (bit_depth == 16) {
        png_set_strip_16(ctx.png_ptr);
    }
    if (color_type == PNG_COLOR_TYPE_PALETTE) {
        png_set_palette_to_rgb(ctx.png_ptr);
    }
    if (color_type == PNG_COLOR_TYPE_GRAY && bit_depth < 8) {
        png_set_expand_gray_1_2_4_to_8(ctx.png_ptr);
    }
    if (color_type == PNG_COLOR_TYPE_GRAY || color_type == PNG_COLOR_TYPE_GRAY_ALPHA) {
        png_set_gray_to_rgb(ctx.png_ptr);
    }
    if ((color_type & PNG_COLOR_MASK_ALPHA) || png_get_valid(ctx.png_ptr, ctx.info_ptr, PNG_INFO_tRNS)) {
        png_color_16 white = {0, 255, 255, 255, 255};
        png_set_background(ctx.png_ptr, &white, PNG_BACKGROUND_GAMMA_SCREEN, 0, 1.0);
    }

    png_read_update_info(ctx.png_ptr, ctx.info_ptr);

    size_t row_bytes = (size_t)width * 3u;
    if (png_get_channels(ctx.png_ptr, ctx.info_ptr) != 3
        || png_get_rowbytes(ctx.png_ptr, ctx.info_ptr) != row_bytes) {
        cleanup_ctx(&ctx);
        return 1;
    }

    ctx.row = (uint8_t *)malloc(row_bytes);
    if (!ctx.row) {
        cleanup_ctx(&ctx);
        return 1;
    }

    ctx.cinfo.err = jpeg_std_error(&ctx.jerr.pub);
    ctx.jerr.pub.error_exit = jpeg_err_exit;
    ctx.jerr.pub.output_message = jpeg_silent_msg;

    if (setjmp(ctx.jerr.env)) {
        cleanup_ctx(&ctx);
        return 1;
    }

    jpeg_create_compress(&ctx.cinfo);
    ctx.jpeg_created = 1;
    jpeg_stdio_dest(&ctx.cinfo, stdout);

    ctx.cinfo.image_width = (JDIMENSION)width;
    ctx.cinfo.image_height = (JDIMENSION)height;
    ctx.cinfo.input_components = 3;
    ctx.cinfo.in_color_space = JCS_RGB;

    jpeg_set_defaults(&ctx.cinfo);
    jpeg_set_quality(&ctx.cinfo, ctx.quality, TRUE);

    /* 4:4:4 chroma (no subsampling) preserves 1px coastlines, borders and text cleanly. */
    ctx.cinfo.comp_info[0].h_samp_factor = 1;
    ctx.cinfo.comp_info[0].v_samp_factor = 1;
    ctx.cinfo.comp_info[1].h_samp_factor = 1;
    ctx.cinfo.comp_info[1].v_samp_factor = 1;
    ctx.cinfo.comp_info[2].h_samp_factor = 1;
    ctx.cinfo.comp_info[2].v_samp_factor = 1;
    ctx.cinfo.optimize_coding = FALSE;

    jpeg_start_compress(&ctx.cinfo, TRUE);

    for (png_uint_32 y = 0; y < height; y++) {
        png_read_row(ctx.png_ptr, ctx.row, NULL);
        JSAMPROW row_ptr = ctx.row;
        jpeg_write_scanlines(&ctx.cinfo, &row_ptr, 1);
    }

    png_read_end(ctx.png_ptr, NULL);
    jpeg_finish_compress(&ctx.cinfo);

    int io_err = (fflush(stdout) != 0) || ferror(stdout);
    cleanup_ctx(&ctx);
    return io_err ? 1 : 0;
}
