#!/usr/bin/env python3
"""Exercise scripts/deploy against a throwaway git origin and a fake docker that only logs its calls."""
import os
from pathlib import Path
import shutil
import stat
import subprocess
import tempfile
import time
import unittest

ROOT = Path(__file__).resolve().parents[2]

FAKE_DOCKER = r'''#!/bin/sh
echo "$*" >> "$FAKE_LOG"
case "$1 $2" in
  "compose ps") echo fakeapp ;;
  "compose exec")
    case "$*" in
      *"-w"*) [ "$SIMPLEMAPPR_IMAGE" = "$FAKE_BAD_IMAGE" ] && echo 500 || echo 200 ;;
      *) [ "$SIMPLEMAPPR_IMAGE" = "$FAKE_BAD_IMAGE" ] && exit 22
         # Like the real editor page: the header comes first and much more follows, so a reader that stops early breaks the pipe.
         echo '<h1 id="site-title">SimpleMappr</h1>'
         head -c 300000 /dev/zero | tr '\0' 'x' || exit 141 ;;
    esac ;;
  "image ls") [ -n "$FAKE_LS_FAILS" ] && exit 1; case "$*" in *simplemappr-backup) printf '%s\n' $FAKE_BACKUP_TAGS ;; *) printf '%s\n' $FAKE_TAGS ;; esac; exit 0 ;;
  "image rm") [ "$3" = "$FAKE_IN_USE" ] && exit 1; exit 0 ;;
  "image inspect") [ -n "$FAKE_NO_PREVIOUS" ] && exit 1
    case "$*" in *"$FAKE_PREVIOUS") echo "$FAKE_PREVIOUS_ID" ;; *) echo sha256:new ;; esac; exit 0 ;;
  "compose up") [ "$SIMPLEMAPPR_IMAGE" = "$FAKE_UNHEALTHY_IMAGE" ] && exit 1; exit 0 ;;
  "compose run") echo "retired 3 compiled template directories, left 0 unverified" ;;
esac
case "$1" in
  inspect) echo true ;;
esac
exit 0
'''


def run(*args, cwd, env=None, check=True):
    return subprocess.run(args, cwd=cwd, env=env, check=check, text=True, capture_output=True)


class DeployTest(unittest.TestCase):
    def setUp(self):
        self.tmp = Path(tempfile.mkdtemp())
        self.addCleanup(shutil.rmtree, self.tmp, True)
        self.git_env = {**os.environ, 'GIT_AUTHOR_NAME': 't', 'GIT_AUTHOR_EMAIL': 't@t', 'GIT_COMMITTER_NAME': 't', 'GIT_COMMITTER_EMAIL': 't@t'}
        origin = self.tmp / 'origin.git'
        run('git', 'init', '-q', '--bare', '-b', 'master', str(origin), cwd=self.tmp)
        seed = self.tmp / 'seed'
        run('git', 'clone', '-q', str(origin), str(seed), cwd=self.tmp, env=self.git_env)
        (seed / 'scripts').mkdir()
        shutil.copy(ROOT / 'scripts/deploy', seed / 'scripts/deploy')
        (seed / 'views').mkdir()
        (seed / 'views/a.html').write_text('one')
        (seed / 'src.txt').write_text('one')
        self.commit(seed, 'first')
        run('git', 'push', '-q', 'origin', 'HEAD:master', cwd=seed, env=self.git_env)
        self.seed = seed
        self.work = self.tmp / 'work'
        run('git', 'clone', '-q', str(origin), str(self.work), cwd=self.tmp, env=self.git_env)
        self.first = self.sha(self.work)
        self.env_file = self.work / '.env'
        self.env_file.write_text("SIMPLEMAPPR_DB_PASSWORD='secret-value'\nSIMPLEMAPPR_IMAGE='simplemappr-detailed:%s'\n" % self.first)
        self.env_file.chmod(0o600)
        self.bin = self.tmp / 'bin'
        self.bin.mkdir()
        docker = self.bin / 'docker'
        docker.write_text(FAKE_DOCKER)
        docker.chmod(docker.stat().st_mode | stat.S_IXUSR)
        self.log = self.tmp / 'docker.log'
        self.log.write_text('')
        self.state = self.tmp / 'state'
        self.env = {**self.git_env, 'PATH': '%s:%s' % (self.bin, os.environ['PATH']), 'FAKE_LOG': str(self.log), 'SIMPLEMAPPR_DEPLOY_STATE': str(self.state),
                    'HOME': str(self.tmp), 'FAKE_BAD_IMAGE': '', 'FAKE_UNHEALTHY_IMAGE': '', 'FAKE_NO_PREVIOUS': '',
                    'FAKE_TAGS': '', 'FAKE_BACKUP_TAGS': '', 'FAKE_PREVIOUS': 'none', 'FAKE_PREVIOUS_ID': '', 'FAKE_IN_USE': '', 'FAKE_LS_FAILS': ''}

    def commit(self, repo, message):
        run('git', 'add', '-A', cwd=repo, env=self.git_env)
        run('git', 'commit', '-q', '-m', message, cwd=repo, env=self.git_env)

    def sha(self, repo):
        return run('git', 'rev-parse', '--short=7', 'HEAD', cwd=repo).stdout.strip()

    def push(self, message, template=False):
        (self.seed / 'src.txt').write_text(message)
        if template:
            (self.seed / 'views/a.html').write_text(message)
        self.commit(self.seed, message)
        run('git', 'push', '-q', 'origin', 'HEAD:master', cwd=self.seed, env=self.git_env)
        return self.sha(self.seed)

    def deploy(self, *args, check=True, **overrides):
        env = {**self.env, **overrides}
        return run('scripts/deploy', *args, cwd=self.work, env=env, check=check)

    def calls(self):
        return [line for line in self.log.read_text().splitlines() if line]

    def image(self):
        return [line for line in self.env_file.read_text().splitlines() if line.startswith('SIMPLEMAPPR_IMAGE=')][0]

    def test_template_change_stops_retires_then_starts_and_keeps_the_env_private(self):
        new = self.push('two', template=True)
        result = self.deploy()
        self.assertIn('Deployed simplemappr-detailed:%s' % new, result.stdout)
        self.assertEqual(self.image(), "SIMPLEMAPPR_IMAGE='simplemappr-detailed:%s'" % new)
        self.assertEqual(stat.S_IMODE(self.env_file.stat().st_mode), 0o600)
        self.assertIn("SIMPLEMAPPR_DB_PASSWORD='secret-value'", self.env_file.read_text())
        self.assertNotIn('secret-value', result.stdout + result.stderr)
        kinds = [' '.join(call.split()[:2]) for call in self.calls() if call.startswith('compose') and call.split()[1] in ('build', 'stop', 'run', 'up')]
        self.assertEqual(kinds, ['compose build', 'compose stop', 'compose run', 'compose up'])
        backups = list(self.state.glob('env.pre-%s-*' % new))
        self.assertEqual(len(backups), 1)
        self.assertEqual(stat.S_IMODE(backups[0].stat().st_mode), 0o600)
        self.assertIn(self.first, backups[0].read_text())
        self.assertTrue([call for call in self.calls() if 'warm-cache' in call], 'deploy warms caches after smoke passes')

    def test_change_without_templates_recreates_the_app_without_a_stop(self):
        self.push('two')
        self.deploy()
        self.assertFalse([call for call in self.calls() if call.startswith('compose stop') or call.startswith('compose run')])
        self.assertTrue([call for call in self.calls() if call.startswith('compose up')])

    def test_running_commit_is_a_no_op_unless_forced(self):
        result = self.deploy()
        self.assertIn('Already deployed', result.stdout)
        self.assertFalse([call for call in self.calls() if call.startswith('compose build')])
        self.deploy('--force')
        self.assertTrue([call for call in self.calls() if call.startswith('compose build')])
        self.assertTrue([call for call in self.calls() if call.startswith('compose stop')], '--force always retires templates')

    def test_failed_checks_roll_back_to_the_previous_image(self):
        new = self.push('two')
        result = self.deploy(check=False, FAKE_BAD_IMAGE='simplemappr-detailed:%s' % new)
        self.assertEqual(result.returncode, 1)
        self.assertIn('Rolling back', result.stdout)
        self.assertEqual(self.image(), "SIMPLEMAPPR_IMAGE='simplemappr-detailed:%s'" % self.first)
        self.assertEqual(len([call for call in self.calls() if call.startswith('compose up')]), 2)
        self.assertFalse([call for call in self.calls() if 'warm-cache' in call], 'rollback does not run warmer')

    def test_unhealthy_start_also_rolls_back(self):
        new = self.push('two')
        result = self.deploy(check=False, FAKE_UNHEALTHY_IMAGE='simplemappr-detailed:%s' % new)
        self.assertEqual(result.returncode, 1)
        self.assertEqual(self.image(), "SIMPLEMAPPR_IMAGE='simplemappr-detailed:%s'" % self.first)

    def test_failed_checks_with_no_previous_image_say_so(self):
        new = self.push('two')
        result = self.deploy(check=False, FAKE_BAD_IMAGE='simplemappr-detailed:%s' % new, FAKE_NO_PREVIOUS='1')
        self.assertEqual(result.returncode, 1)
        self.assertIn('no previous image', result.stderr)

    def removed(self):
        return [call.split()[-1] for call in self.calls() if call.startswith('image rm')]

    def test_success_removes_old_deploy_images_but_not_recent_running_previous_or_other_tags(self):
        new = self.push('two')
        # Newest first, as docker lists them. The previous image is old here, as after redeploying an earlier commit.
        tags = [new, 'aaaaaa1', 'aaaaaa2', 'aaaaaa3', 'local', 'sha256-abc', '<none>', 'aaaaaa4', self.first, 'aaaaaa5']
        result = self.deploy(FAKE_TAGS=' '.join(tags), FAKE_IN_USE='simplemappr-detailed:aaaaaa4')
        self.assertEqual(self.removed(), ['simplemappr-detailed:aaaaaa3', 'simplemappr-detailed:aaaaaa4', 'simplemappr-detailed:aaaaaa5'])
        self.assertIn('removed 2 old deploy images', result.stdout)
        self.assertIn('image ls --format {{.Tag}} simplemappr-detailed', self.calls())
        self.assertIn('builder prune --force --filter until=168h', self.calls())
        self.assertFalse([call for call in self.calls() if call.startswith('image rm') and '-f' in call.split()])

    def test_success_removes_old_backup_images_but_not_recent_or_previous_ones(self):
        self.push('two')
        ids = [digit * 64 for digit in '123456']
        tags = ['sha256-' + ids[0], 'keep-me', 'sha256-' + ids[1], 'sha256-' + ids[2], 'sha256-' + ids[3], 'sha256-' + ids[4], 'sha256-' + ids[5]]
        recovery = self.tmp / 'simplemappr-recovery'
        # Two backups share the image that goes; the last one's image went earlier, without this script.
        for name, image in {'recent': ids[0], 'old': ids[3], 'old-again': ids[3], 'previous': ids[4], 'orphan': '9' * 64}.items():
            (recovery / name).mkdir(parents=True)
            (recovery / name / 'manifest.json').write_text('{\n  "appImageId": "sha256:%s"\n}\n' % image)
            (recovery / name / 'database.sql').write_text('data')
            self.age(recovery / name / 'manifest.json', 15)
        (recovery / 'notes.log').write_text('mine')
        result = self.deploy(FAKE_BACKUP_TAGS=' '.join(tags), FAKE_PREVIOUS='simplemappr-detailed:%s' % self.first, FAKE_PREVIOUS_ID='sha256:' + ids[4])
        self.assertEqual(self.removed(), ['simplemappr-backup:sha256-' + ids[3], 'simplemappr-backup:sha256-' + ids[5]])
        self.assertEqual(sorted(path.name for path in recovery.iterdir()), ['notes.log', 'orphan', 'previous', 'recent'])
        self.assertIn('2 old backup images with 2 backups', result.stdout)

    def age(self, path, days):
        then = time.time() - days * 86400
        os.utime(path, (then, then))

    def test_a_backup_younger_than_two_weeks_stays_with_its_image(self):
        self.push('two')
        ids = [digit * 64 for digit in '12345']
        recovery = self.tmp / 'simplemappr-recovery'
        # One image has an old and a young backup, so it and both backups stay.
        for name, image, days in [('young', ids[3], 13), ('shared', ids[3], 30), ('old', ids[4], 15)]:
            (recovery / name).mkdir(parents=True)
            (recovery / name / 'manifest.json').write_text('{"appImageId": "sha256:%s"}' % image)
            self.age(recovery / name / 'manifest.json', days)
        self.deploy(FAKE_BACKUP_TAGS=' '.join('sha256-' + value for value in ids))
        self.assertEqual(self.removed(), ['simplemappr-backup:sha256-' + ids[4]])
        self.assertEqual(sorted(path.name for path in recovery.iterdir()), ['shared', 'young'])

    def test_a_backup_stays_when_its_image_cannot_be_removed(self):
        self.push('two')
        ids = [digit * 64 for digit in '1234']
        bundle = self.tmp / 'simplemappr-recovery/old'
        bundle.mkdir(parents=True)
        (bundle / 'manifest.json').write_text('{"appImageId": "sha256:%s"}' % ids[3])
        self.age(bundle / 'manifest.json', 15)
        self.deploy(FAKE_BACKUP_TAGS=' '.join('sha256-' + value for value in ids), FAKE_IN_USE='simplemappr-backup:sha256-' + ids[3])
        self.assertTrue((bundle / 'manifest.json').exists())

    def test_saved_env_files_go_with_their_image(self):
        self.push('two')
        self.state.mkdir()
        for tag in ['aaaaaa1', 'aaaaaa4']:
            (self.state / ('env.pre-' + tag)).write_text("SIMPLEMAPPR_IMAGE='simplemappr-detailed:%s'\n" % tag)
        self.deploy(FAKE_TAGS='aaaaaa1 aaaaaa2 aaaaaa3 aaaaaa4')
        self.assertTrue((self.state / 'env.pre-aaaaaa1').exists())
        self.assertFalse((self.state / 'env.pre-aaaaaa4').exists())

    def test_nothing_is_cleaned_up_after_a_rollback_or_dry_run(self):
        new = self.push('two')
        tags = 'aaaaaa1 aaaaaa2 aaaaaa3 aaaaaa4'
        backups = ' '.join('sha256-' + digit * 64 for digit in '12345')
        self.deploy('--dry-run', FAKE_TAGS=tags, FAKE_BACKUP_TAGS=backups)
        self.deploy(check=False, FAKE_TAGS=tags, FAKE_BACKUP_TAGS=backups, FAKE_BAD_IMAGE='simplemappr-detailed:%s' % new)
        self.assertEqual(self.removed(), [])
        self.assertFalse([call for call in self.calls() if call.startswith('builder prune')])

    def test_a_failed_cleanup_does_not_fail_the_deploy(self):
        self.push('two')
        result = self.deploy(FAKE_LS_FAILS='1')
        self.assertEqual(result.returncode, 0)
        self.assertIn('the deploy itself succeeded', result.stderr)

    def test_dry_run_builds_and_verifies_but_never_touches_the_site_or_env(self):
        self.push('two', template=True)
        before = self.env_file.read_text()
        result = self.deploy('--dry-run')
        self.assertIn('Dry run complete', result.stdout)
        self.assertEqual(self.env_file.read_text(), before)
        self.assertFalse([call for call in self.calls() if call.split()[:2] in (['compose', 'stop'], ['compose', 'up'], ['compose', 'run'])])
        self.assertFalse([call for call in self.calls() if 'warm-cache' in call])
        self.assertTrue([call for call in self.calls() if call.startswith('compose build')])

    def test_uncommitted_changes_and_unknown_options_are_refused(self):
        (self.work / 'src.txt').write_text('local edit')
        result = self.deploy(check=False)
        self.assertEqual(result.returncode, 1)
        self.assertIn('uncommitted changes', result.stderr)
        self.assertEqual(self.calls(), [])
        self.assertEqual(self.deploy('--bogus', check=False).returncode, 2)

    def test_diverged_checkout_is_not_overwritten(self):
        self.push('two')
        (self.work / 'extra.txt').write_text('local commit')
        self.commit(self.work, 'local only')
        result = self.deploy(check=False)
        self.assertEqual(result.returncode, 1)
        self.assertIn('cannot be fast-forwarded', result.stderr)

    def test_a_changed_deploy_script_restarts_itself_once(self):
        script = (self.seed / 'scripts/deploy')
        script.write_text(script.read_text() + '\n# changed upstream\n')
        self.commit(self.seed, 'update deploy')
        run('git', 'push', '-q', 'origin', 'HEAD:master', cwd=self.seed, env=self.git_env)
        result = self.deploy()
        self.assertEqual(result.stdout.count('scripts/deploy changed'), 1)
        self.assertIn('Deployed', result.stdout)


if __name__ == '__main__':
    unittest.main()
