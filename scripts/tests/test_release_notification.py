import base64
import contextlib
import email.message
import email.utils
import io
import os
from unittest.mock import patch
import hashlib
import hmac
import importlib.util
import json
from pathlib import Path
import unittest
import urllib.error

SCRIPT = Path(__file__).resolve().parents[1] / 'release_notification.py'
spec = importlib.util.spec_from_file_location('notification', SCRIPT)
n = importlib.util.module_from_spec(spec)
spec.loader.exec_module(n)


class FakeClock:
    """Stands in for the time module so npm retries advance a virtual clock."""

    def __init__(self):
        self.now = 0.0
        self.sleeps = []

    def monotonic(self):
        return self.now

    def sleep(self, seconds):
        self.sleeps.append(seconds)
        self.now += seconds

    def time(self):
        return 1_700_000_000 + self.now


class ReleaseNotificationTest(unittest.TestCase):
    def run_data(self, **overrides):
        return {'id': 42, 'path': '.github/workflows/release.yml', 'event': 'push',
                'status': 'completed', 'conclusion': 'success', 'head_branch': 'v4.1.6',
                'head_sha': 'a' * 40, 'run_attempt': 1, 'head_repository': {'full_name': 'allocator-one/rcl'},
                **overrides}

    def test_only_successful_stable_release_runs_from_this_repository(self):
        self.assertEqual(n.validate_run(self.run_data(path='.github/workflows/release.yml@main'), 'allocator-one/rcl'),
                         ('4.1.6', 'a' * 40, 1))
        for change in [{'conclusion': 'failure'}, {'status': 'in_progress'},
                       {'event': 'pull_request'}, {'head_branch': 'main'},
                       {'head_branch': 'v4.1.6-beta.1'}, {'path': '.github/workflows/ci.yml'},
                       {'head_repository': {'full_name': 'attacker/rcl'}}, {'head_repository': None},
                       {'head_branch': None}, {'head_sha': None}, {'run_attempt': 0}]:
            with self.subTest(change=change), self.assertRaises(n.NotificationError):
                n.validate_run(self.run_data(**change), 'allocator-one/rcl')

    def test_previous_published_stable_version_ignores_newer_and_prerelease(self):
        self.assertEqual(n.previous_version({'versions': {'4.1.5': {}, '4.1.6': {}, '4.1.7': {},
                                                            '4.1.6-beta.1': {}, '3.10.0': {}}}, '4.1.6'), '4.1.5')
        self.assertIsNone(n.previous_version({'versions': {'4.1.6': {}}}, '4.1.6'))

    def test_payload_bounds_evidence_and_labels_product(self):
        comparison = {'total_commits': 301, 'commits': [
            {'sha': 'b' * 40, 'commit': {'message': 'a' * 10000, 'author': {'name': 'Ada', 'email': 'private@example.com'}},
             'author': {'login': 'ada', 'type': 'User'}} for _ in range(100)],
            'files': [{'filename': f'{i}.py', 'status': 'modified', 'additions': i, 'deletions': 1} for i in range(300)]}
        p = n.build_payload('allocator-one/rcl', '4.1.6', '4.1.5', comparison)
        self.assertEqual(p['release_header'], '**RCL 4.1.6**\n\n')
        self.assertIn('v4.1.5...v4.1.6', p['full_diff_footer'])
        self.assertTrue(p['commits_truncated'])
        self.assertTrue(p['files_truncated'])
        self.assertLess(len(n.encode_payload(p)), 256 * 1024)
        self.assertNotIn('private@example.com', json.dumps(p))
        self.assertEqual(p['commits'][0]['author_name'], 'Ada')

    def test_payload_keeps_the_most_recent_bounded_commits(self):
        comparison = {'total_commits': 81, 'commits': [
            {'sha': f'{index:040x}', 'commit': {'message': str(index), 'author': {}}, 'author': {}}
            for index in range(81)]}
        payload = n.build_payload('allocator-one/rcl', '4.1.6', '4.1.5', comparison)
        self.assertEqual(payload['included_commits'], 80)
        self.assertEqual(payload['commits'][0]['message'], '1')
        self.assertEqual(payload['commits'][-1]['message'], '80')

    def test_first_stable_release_has_no_compare_fields(self):
        payload = n.build_payload('allocator-one/rcl', '1.0.0', None, {'commits': [], 'files': []})
        self.assertIsNone(payload['previous_version'])
        self.assertIsNone(payload['compare_url'])
        self.assertEqual(payload['full_diff_footer'], '')

    def test_comparison_fetches_last_page_when_initial_page_is_not_complete(self):
        calls = []

        def github(path):
            calls.append(path)
            return ({'total_commits': 101, 'commits': [{'sha': str(index)} for index in range(1, 101)]}
                    if len(calls) == 1 else {'commits': [{'sha': '101'}]})

        comparison = n.latest_comparison(github, 'b' * 40, 'a' * 40)
        self.assertEqual([commit['sha'] for commit in comparison['commits']], [str(index) for index in range(22, 102)])
        self.assertEqual(calls, [f'compare/{"b" * 40}...{"a" * 40}?per_page=100',
                                 f'compare/{"b" * 40}...{"a" * 40}?per_page=100&page=2'])

    def test_attestation_requires_expected_subject_workflow_commit_and_run(self):
        digest = b'x' * 64
        integrity = 'sha512-' + base64.b64encode(digest).decode()
        payload = {'predicateType': n.SLSA_V1,
                   'subject': [{'name': 'pkg:npm/review-council@4.1.6', 'digest': {'sha512': digest.hex()}}],
                   'predicate': {'buildDefinition': {'externalParameters': {'workflow': {
                       'repository': 'https://github.com/allocator-one/rcl', 'path': '.github/workflows/release.yml',
                       'ref': 'refs/tags/v4.1.6'}}, 'resolvedDependencies': [{'digest': {'gitCommit': 'a' * 40}}]},
                                 'runDetails': {'metadata': {'invocationId':
                                     'https://github.com/allocator-one/rcl/actions/runs/42/attempts/1'}}}}
        attestation = {'attestations': [{'bundle': {'dsseEnvelope': {
            'payload': base64.b64encode(json.dumps(payload).encode()).decode()}}}]}
        document = {'dist': {'integrity': integrity, 'attestations': {'url': n.attestation_url('review-council', '4.1.6')},
                              }, 'attestations': attestation['attestations']}
        n.validate_attestation(document, 'review-council', '4.1.6', 'allocator-one/rcl', 'a' * 40, '42', 1)
        n.validate_attestation(document, 'review-council', '4.1.6', 'allocator-one/rcl', 'a' * 40, '42', 2)
        with self.assertRaises(n.NotificationError):
            n.validate_attestation(document, 'review-council', '4.1.6', 'allocator-one/rcl', 'a' * 40, '42', 0)
        future_payload = json.loads(json.dumps(payload))
        future_payload['predicate']['runDetails']['metadata']['invocationId'] = \
            'https://github.com/allocator-one/rcl/actions/runs/42/attempts/2'
        document['attestations'][0]['bundle']['dsseEnvelope']['payload'] = base64.b64encode(json.dumps(future_payload).encode()).decode()
        with self.assertRaises(n.NotificationError):
            n.validate_attestation(document, 'review-council', '4.1.6', 'allocator-one/rcl', 'a' * 40, '42', 1)
        document['attestations'][0]['bundle']['dsseEnvelope']['payload'] = base64.b64encode(json.dumps({**payload, 'subject': []}).encode()).decode()
        with self.assertRaises(n.NotificationError):
            n.validate_attestation(document, 'review-council', '4.1.6', 'allocator-one/rcl', 'a' * 40, '42', 1)

    def test_scoped_attestation_url_and_subject_match_the_registry_format(self):
        # Formats as served for @sigstore/core@4.0.1: dist.attestations.url and the provenance subject name.
        self.assertEqual(n.attestation_url('@sigstore/core', '4.0.1'),
                         'https://registry.npmjs.org/-/npm/v1/attestations/@sigstore%2fcore@4.0.1')
        self.assertEqual(n.package_url('@sigstore/core', '4.0.1'), 'pkg:npm/%40sigstore/core@4.0.1')
        self.assertEqual(n.attestation_url('review-council', '4.4.19'),
                         'https://registry.npmjs.org/-/npm/v1/attestations/review-council@4.4.19')
        self.assertEqual(n.package_url('review-council', '4.4.19'), 'pkg:npm/review-council@4.4.19')

    def test_scoped_attestation_validates_for_the_rcl_package(self):
        digest = b'y' * 64
        payload = {'predicateType': n.SLSA_V1,
                   'subject': [{'name': 'pkg:npm/%40allocator-one/rcl@4.5.0', 'digest': {'sha512': digest.hex()}}],
                   'predicate': {'buildDefinition': {'externalParameters': {'workflow': {
                       'repository': 'https://github.com/allocator-one/rcl', 'path': '.github/workflows/release.yml',
                       'ref': 'refs/tags/v4.5.0'}}, 'resolvedDependencies': [{'digest': {'gitCommit': 'a' * 40}}]},
                                 'runDetails': {'metadata': {'invocationId':
                                     'https://github.com/allocator-one/rcl/actions/runs/42/attempts/1'}}}}
        document = {'dist': {'integrity': 'sha512-' + base64.b64encode(digest).decode(), 'attestations': {
            'url': 'https://registry.npmjs.org/-/npm/v1/attestations/@allocator-one%2frcl@4.5.0'}},
            'attestations': [{'bundle': {'dsseEnvelope': {
                'payload': base64.b64encode(json.dumps(payload).encode()).decode()}}}]}
        n.validate_attestation(document, '@allocator-one/rcl', '4.5.0', 'allocator-one/rcl', 'a' * 40, '42', 1)
        unencoded = {**payload, 'subject': [{**payload['subject'][0], 'name': 'pkg:npm/@allocator-one/rcl@4.5.0'}]}
        document['attestations'][0]['bundle']['dsseEnvelope']['payload'] = base64.b64encode(json.dumps(unencoded).encode()).decode()
        with self.assertRaises(n.NotificationError):
            n.validate_attestation(document, '@allocator-one/rcl', '4.5.0', 'allocator-one/rcl', 'a' * 40, '42', 1)

    def test_signature_binds_exact_bytes_and_key_is_product_version_stable(self):
        body = n.encode_payload({'current_version': '4.1.6'})
        headers = n.signed_headers('x' * 43, 'allocator-one/rcl', '4.1.6', body, 123)
        expected = hmac.new(('x' * 43).encode(), b'123.' + body, hashlib.sha256).hexdigest()
        self.assertEqual(headers['X-Infra-One-Signature'], 'sha256=' + expected)
        self.assertEqual(headers['Idempotency-Key'], 'rcl-npm-v4.1.6')
        self.assertNotEqual(headers['Idempotency-Key'], n.signed_headers('x' * 43, 'allocator-one/harness-cli', '4.1.6', body, 123)['Idempotency-Key'])

    def test_cli_releases_announce_as_infra_one_cli_and_keep_the_reconciliation_key(self):
        repository = 'allocator-one/harness-cli'
        payload = n.build_payload(repository, '1.38.0', '1.37.2', {'total_commits': 0, 'commits': [], 'files': []})
        self.assertEqual(payload['release_header'], '**Infra One CLI 1.38.0**\n\n')
        self.assertEqual(payload['product'], 'Infra One CLI')
        self.assertEqual(payload['package'], '@allocator-one/infraone')
        self.assertEqual(payload['npm_url'], 'https://www.npmjs.com/package/@allocator-one/infraone/v/1.38.0')
        # The key must stay what it was while the product was called Harness CLI: a new key re-posts
        # the announcement and orphans the history reconciliation reads.
        headers = n.signed_headers('x' * 43, repository, '1.38.0', n.encode_payload(payload), 123)
        self.assertEqual(headers['Idempotency-Key'], 'harness-cli-npm-v1.38.0')

    def test_cli_release_checks_the_published_package_against_the_private_source_manifest(self):
        repository = 'allocator-one/harness-cli'
        source = {'name': '@allocator-one/harness-cli', 'version': '1.38.0', 'private': True}
        published = {'name': '@allocator-one/infraone', 'version': '1.38.0', 'gitHead': 'a' * 40}
        previous = {'name': '@allocator-one/infraone', 'version': '1.37.2', 'gitHead': 'b' * 40}
        responses = [self.run_data(head_branch='v1.38.0', head_repository={'full_name': repository},
                                   path='.github/workflows/release.yml'),
                     {'sha': 'a' * 40},
                     {'content': base64.b64encode(json.dumps(source).encode()).decode()},
                     {'versions': {'1.37.2': previous, '1.38.0': published}},
                     {'sha': 'b' * 40},
                     {'status': 'ahead', 'total_commits': 1, 'commits': [], 'files': []}]
        env = {'GITHUB_REPOSITORY': repository, 'RELEASE_RUN_ID': '42', 'GH_TOKEN': 'private-github-token',
               'NOTIFICATION_DRY_RUN': '1'}
        output = io.StringIO()
        with patch.dict(os.environ, env, clear=True), patch.object(n, 'json_response', side_effect=responses), \
                patch.object(n, 'request') as post, contextlib.redirect_stdout(output):
            n.main()
        post.assert_not_called()
        self.assertIn('Validated allocator-one/harness-cli v1.38.0', output.getvalue())

    def test_rejects_wrong_publication_identity(self):
        n.validate_package({'name': 'review-council', 'version': '4.1.6'}, 'review-council', '4.1.6', 'a' * 40)
        for publication in [{'name': 'other', 'version': '4.1.6'},
                            {'name': 'review-council', 'version': '4.1.5'},
                            {'name': 'review-council', 'version': '4.1.6', 'gitHead': 'b' * 40}]:
            with self.assertRaises(n.NotificationError):
                n.validate_package(publication, 'review-council', '4.1.6', 'a' * 40)

    def test_end_to_end_verification_posts_only_after_all_evidence_matches(self):
        manifest = {'name': '@allocator-one/rcl', 'version': '4.1.6'}
        published_manifest = {**manifest, 'gitHead': 'a' * 40}
        previous_manifest = {'name': '@allocator-one/rcl', 'version': '4.1.5', 'gitHead': 'b' * 40}
        responses = [self.run_data(), {'sha': 'a' * 40},
                     {'content': base64.b64encode(json.dumps(manifest).encode()).decode()},
                     {'versions': {'4.1.5': previous_manifest, '4.1.6': published_manifest}},
                     {'sha': 'b' * 40},
                     {'status': 'ahead', 'total_commits': 1, 'commits': [], 'files': []}]
        env = {'GITHUB_REPOSITORY': 'allocator-one/rcl', 'RELEASE_RUN_ID': '42', 'GH_TOKEN': 'private-github-token',
               'INFRA_ONE_RELEASE_WEBHOOK_URL': 'https://venture.infra.one/api/webhooks/automations/56840af9-aa90-4afe-98cf-45fcd42bd0fe',
               'INFRA_ONE_RELEASE_WEBHOOK_SECRET': 'x' * 43}
        with patch.dict(os.environ, env, clear=True), patch.object(n, 'json_response', side_effect=responses), \
                patch.object(n, 'request', return_value=b'') as post, \
                contextlib.redirect_stdout(io.StringIO()):
            n.main()
        self.assertEqual(post.call_count, 1)
        self.assertNotIn('Authorization', post.call_args.kwargs['headers'])
        self.assertEqual(json.loads(post.call_args.kwargs['body'])['current_version'], '4.1.6')
        self.assertEqual(post.call_args.kwargs['headers']['Idempotency-Key'], 'rcl-npm-v4.1.6')

    def test_waits_for_npm_to_serve_a_fresh_publish(self):
        published = {'versions': {'4.1.5': {}, '4.1.6': {'gitHead': 'a' * 40}}}
        clock = FakeClock()
        replies = [n.NotificationError('Request failed with HTTP 404', transient=True), {'versions': {'4.1.5': {}}}, published]
        with patch.object(n, 'time', clock), patch.object(n, 'json_response', side_effect=replies) as lookup, \
                contextlib.redirect_stderr(io.StringIO()) as stderr:
            self.assertEqual(n.published_release('@allocator-one/rcl', '4.1.6'), (published, {}))
        self.assertEqual(clock.sleeps, [10, 20])
        self.assertEqual({call.args[0] for call in lookup.call_args_list}, {'https://registry.npmjs.org/%40allocator-one%2Frcl'})
        self.assertIn('npm does not serve @allocator-one/rcl@4.1.6 yet (Release version is not published on npm)', stderr.getvalue())

    def test_waits_for_npm_attestations_of_a_fresh_publish(self):
        published = {'versions': {'4.1.6': {'name': '@allocator-one/rcl', 'version': '4.1.6'}}}
        attestation = {'attestations': []}
        clock = FakeClock()
        replies = [published, n.NotificationError('Request failed with HTTP 404', transient=True), published, attestation]
        with patch.object(n, 'time', clock), patch.object(n, 'json_response', side_effect=replies) as lookup, \
                contextlib.redirect_stderr(io.StringIO()):
            self.assertEqual(n.published_release('@allocator-one/rcl', '4.1.6'), (published, attestation))
        self.assertEqual(clock.sleeps, [10])
        self.assertEqual(lookup.call_args_list[-1].args[0],
                         'https://registry.npmjs.org/-/npm/v1/attestations/@allocator-one%2frcl@4.1.6')

    def test_npm_wait_is_bounded_and_fails_closed(self):
        clock = FakeClock()
        with patch.object(n, 'time', clock), patch.object(n, 'json_response', return_value={'versions': {'4.1.5': {}}}), \
                contextlib.redirect_stderr(io.StringIO()), \
                self.assertRaisesRegex(n.NotificationError, 'Release version is not published on npm'):
            n.published_release('@allocator-one/rcl', '4.1.6')
        self.assertEqual(clock.sleeps[:4], [10, 20, 30, 60])
        self.assertEqual(set(clock.sleeps[3:]), {60})
        self.assertLessEqual(sum(clock.sleeps), n.NPM_VISIBILITY_SECONDS)
        self.assertGreater(sum(clock.sleeps) + 60, n.NPM_VISIBILITY_SECONDS)

    def test_npm_wait_retries_only_transient_failures(self):
        for permanent in [n.NotificationError('Request failed with HTTP 403', retry_after=5),
                          n.NotificationError('Invalid JSON response')]:
            clock = FakeClock()
            with self.subTest(error=str(permanent)), patch.object(n, 'time', clock), \
                    patch.object(n, 'json_response', side_effect=[permanent]), \
                    self.assertRaisesRegex(n.NotificationError, str(permanent)):
                n.published_release('@allocator-one/rcl', '4.1.6')
            self.assertEqual(clock.sleeps, [])

    def test_npm_wait_honors_a_longer_retry_after(self):
        published = {'versions': {'4.1.6': {'gitHead': 'a' * 40}}}
        for retry_after, sleeps in [(45, [45]), (3, [10]), (None, [10])]:
            clock = FakeClock()
            limited = n.NotificationError('Request failed with HTTP 429', transient=True, retry_after=retry_after)
            with self.subTest(retry_after=retry_after), patch.object(n, 'time', clock), \
                    patch.object(n, 'json_response', side_effect=[limited, published]), \
                    contextlib.redirect_stderr(io.StringIO()) as stderr:
                self.assertEqual(n.published_release('@allocator-one/rcl', '4.1.6'), (published, {}))
            self.assertEqual(clock.sleeps, sleeps)
            self.assertIn(f'retrying in {sleeps[0]}s', stderr.getvalue())

    def test_retry_after_past_the_npm_window_fails_closed_at_once(self):
        clock = FakeClock()
        limited = n.NotificationError('Request failed with HTTP 429', transient=True,
                                      retry_after=n.NPM_VISIBILITY_SECONDS + 1)
        with patch.object(n, 'time', clock), patch.object(n, 'json_response', side_effect=[limited]), \
                contextlib.redirect_stderr(io.StringIO()) as stderr, \
                self.assertRaisesRegex(n.NotificationError, 'HTTP 429'):
            n.published_release('@allocator-one/rcl', '4.1.6')
        self.assertEqual(clock.sleeps, [])
        self.assertIn(f'npm asked to wait {n.NPM_VISIBILITY_SECONDS + 1}s', stderr.getvalue())

    def test_a_short_retry_after_is_not_blamed_when_the_window_runs_out(self):
        # Five seconds remain: the scheduled 10 s wait, not npm's 3 s, ends the window.
        clock = FakeClock()
        limited = n.NotificationError('Request failed with HTTP 429', transient=True, retry_after=3)
        with patch.object(n, 'time', clock), patch.object(n, 'json_response', side_effect=[limited]), \
                patch.object(n, 'NPM_VISIBILITY_SECONDS', 5), \
                contextlib.redirect_stderr(io.StringIO()) as stderr, \
                self.assertRaisesRegex(n.NotificationError, 'HTTP 429'):
            n.published_release('@allocator-one/rcl', '4.1.6')
        self.assertEqual(clock.sleeps, [])
        self.assertEqual(stderr.getvalue(), '')
        # Nor when npm asks for longer but the schedule had already run out.
        limited.retry_after = 30
        with patch.object(n, 'time', clock), patch.object(n, 'json_response', side_effect=[limited]), \
                patch.object(n, 'NPM_VISIBILITY_SECONDS', 5), \
                contextlib.redirect_stderr(io.StringIO()) as stderr, \
                self.assertRaisesRegex(n.NotificationError, 'HTTP 429'):
            n.published_release('@allocator-one/rcl', '4.1.6')
        self.assertEqual(stderr.getvalue(), '')

    def test_request_reads_retry_after(self):
        clock = FakeClock()
        cases = [('120', 120), (' 7 ', 7), ('0', 0), ('000', 0), ('0000000001', 1), ('9' * 40, 10 ** 9),
                 (email.utils.formatdate(clock.time() + 90, usegmt=True), 90),
                 (email.utils.formatdate(clock.time() - 90, usegmt=True), 0),
                 (email.utils.formatdate(clock.time() + 60), 60),  # '-0000': no zone, read as UTC
                 ('Fri, 31 Dec 99999 23:59:59 GMT', None),
                 ('soon', None), ('-5', None), ('1.5', None), (None, None)]
        for value, expected in cases:
            headers = email.message.Message()
            if value is not None:
                headers['Retry-After'] = value
            failure = urllib.error.HTTPError('https://registry.npmjs.org/x', 429, 'error', headers, None)
            with self.subTest(value=value), patch.object(n, 'time', clock), \
                    patch.object(n.urllib.request, 'build_opener') as opener, \
                    self.assertRaises(n.NotificationError) as raised:
                opener.return_value.open.side_effect = failure
                n.request('https://registry.npmjs.org/x')
            self.assertEqual(raised.exception.retry_after, expected)
            self.assertTrue(raised.exception.transient)

    def test_request_marks_lag_like_failures_transient(self):
        def failure(code):
            return urllib.error.HTTPError('https://registry.npmjs.org/x', code, 'error', {}, None)

        for code, transient in [(404, True), (429, True), (500, True), (503, True), (401, False), (403, False)]:
            with self.subTest(code=code), patch.object(n.urllib.request, 'build_opener') as opener, \
                    self.assertRaises(n.NotificationError) as raised:
                opener.return_value.open.side_effect = failure(code)
                n.request('https://registry.npmjs.org/x')
            self.assertEqual(raised.exception.transient, transient)
        with patch.object(n.urllib.request, 'build_opener') as opener, self.assertRaises(n.NotificationError) as raised:
            opener.return_value.open.side_effect = TimeoutError()
            n.request('https://registry.npmjs.org/x')
        self.assertTrue(raised.exception.transient)

    def test_visible_release_with_wrong_identity_fails_without_waiting(self):
        manifest = {'name': '@allocator-one/rcl', 'version': '4.1.6'}
        responses = [self.run_data(), {'sha': 'a' * 40},
                     {'content': base64.b64encode(json.dumps(manifest).encode()).decode()},
                     {'versions': {'4.1.6': {**manifest, 'gitHead': 'b' * 40}}}]
        env = {'GITHUB_REPOSITORY': 'allocator-one/rcl', 'RELEASE_RUN_ID': '42', 'GH_TOKEN': 'private-github-token',
               'INFRA_ONE_RELEASE_WEBHOOK_URL': 'https://venture.infra.one/api/webhooks/automations/56840af9-aa90-4afe-98cf-45fcd42bd0fe',
               'INFRA_ONE_RELEASE_WEBHOOK_SECRET': 'x' * 43}
        clock = FakeClock()
        with patch.dict(os.environ, env, clear=True), patch.object(n, 'time', clock), \
                patch.object(n, 'json_response', side_effect=responses), patch.object(n, 'request') as post, \
                self.assertRaisesRegex(n.NotificationError, 'identity does not match'):
            n.main()
        self.assertEqual(clock.sleeps, [])
        post.assert_not_called()

    def test_failed_run_and_moved_tag_never_send_to_webhook(self):
        env = {'GITHUB_REPOSITORY': 'allocator-one/rcl', 'RELEASE_RUN_ID': '42', 'GH_TOKEN': 'private-github-token',
               'INFRA_ONE_RELEASE_WEBHOOK_URL': 'https://venture.infra.one/api/webhooks/automations/56840af9-aa90-4afe-98cf-45fcd42bd0fe',
               'INFRA_ONE_RELEASE_WEBHOOK_SECRET': 'x' * 43}
        for replies in [[self.run_data(conclusion='failure')], [self.run_data(), {'sha': 'b' * 40}]]:
            with patch.dict(os.environ, env, clear=True), patch.object(n, 'json_response', side_effect=replies), \
                    patch.object(n, 'request') as post, self.assertRaises(n.NotificationError):
                n.main()
            post.assert_not_called()

    def test_rejects_redirects_and_non_production_webhook_configuration(self):
        good = 'https://venture.infra.one/api/webhooks/automations/56840af9-aa90-4afe-98cf-45fcd42bd0fe'
        n.validate_webhook(good, 'x' * 43)
        for url in [good + '?token=1', good.replace('venture.infra.one', 'evil.example'),
                    good.replace('https:', 'http:'), good.replace('/api/', ':444/api/')]:
            with self.assertRaises(n.NotificationError):
                n.validate_webhook(url, 'x' * 43)
        self.assertIsNone(n.NoRedirect().redirect_request(None, None, 302, '', {}, good))


if __name__ == '__main__':
    unittest.main()
