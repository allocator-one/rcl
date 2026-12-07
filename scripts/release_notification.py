#!/usr/bin/env python3
"""Announce a verified npm release through Infra One's signed agent webhook.

Runs only trusted default-branch code; release contents are read as evidence.
No third-party Python dependencies and no release/package code execution.
"""
from __future__ import annotations

import base64
import datetime
import email.utils
import hashlib
import hmac
import json
import math
import os
import re
import sys
import time
import typing
import urllib.error
import urllib.parse
import urllib.request

class Project(typing.NamedTuple):
    """One announced project.

    `package` is what npm serves and the announcement links to. `key` is the
    idempotency prefix and must never change for a project, or its next release
    posts twice and reconciliation loses the history. `source_package` is the
    name in the repository's own package.json when that is not the published
    package (a private root that assembles the published one).
    """
    package: str
    product: str
    key: str
    source_package: str | None = None


PROJECTS = {
    'allocator-one/rcl': Project('@allocator-one/rcl', 'RCL', 'rcl'),
    # The repository, its private root package and the key keep the name from when the product was
    # "Harness CLI"; only @allocator-one/infraone ships. Do not rename the key: see Project.
    'allocator-one/harness-cli': Project('@allocator-one/infraone', 'Infra One CLI', 'harness-cli',
                                         source_package='@allocator-one/harness-cli'),
}
STABLE = re.compile(r'(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)\Z')
MAX_PAYLOAD = 256 * 1024
MAX_RESPONSE = 16 * 1024 * 1024
NPM_REGISTRY = 'https://registry.npmjs.org'
# The registry and its CDN can serve a fresh publish's metadata minutes after the
# tarball, so a release that is not visible yet is retried for a bounded window.
# A Retry-After from the registry lengthens the next wait but never the window.
NPM_VISIBILITY_SECONDS = 600
NPM_RETRY_DELAYS = (10, 20, 30, 60)
SLSA_V1 = 'https://slsa.dev/provenance/v1'


class NotificationError(Exception):
    """A failure safe to print without credentials or upstream response bodies.

    `transient` marks failures that a later identical request can clear: a
    missing resource, rate limiting, a server error or a network failure.
    `retry_after` is the wait in seconds the server asked for, if any.
    """

    def __init__(self, message, *, transient=False, retry_after=None):
        super().__init__(message)
        self.transient = transient
        self.retry_after = retry_after


class NoRedirect(urllib.request.HTTPRedirectHandler):
    def redirect_request(self, req, fp, code, msg, headers, newurl):
        return None


def request(url, *, headers=None, body=None):
    req = urllib.request.Request(url, data=body, headers=headers or {})
    try:
        with urllib.request.build_opener(NoRedirect()).open(req, timeout=30) as response:
            data = response.read(MAX_RESPONSE + 1)
            if len(data) > MAX_RESPONSE:
                raise NotificationError('Response exceeds the size limit')
            return data
    except urllib.error.HTTPError as error:
        raise NotificationError(f'Request failed with HTTP {error.code}',
                                transient=error.code in (404, 429) or error.code >= 500,
                                retry_after=retry_after_seconds(error.headers)) from None
    except OSError:
        raise NotificationError('Request failed or timed out', transient=True) from None
    except ValueError:
        raise NotificationError('Request failed or timed out') from None


def retry_after_seconds(headers):
    """Return the wait a Retry-After header asks for, or None when absent or unreadable."""
    value = headers.get('Retry-After') if headers is not None else None
    if not isinstance(value, str):
        return None
    value = value.strip()
    if re.fullmatch(r'[0-9]+', value):
        digits = value.lstrip('0') or '0'
        # Longer values are far past any wait we accept; this also keeps int() inside its digit limit.
        return int(digits) if len(digits) <= 9 else 10 ** 9
    try:
        when = email.utils.parsedate_to_datetime(value)
        if when.tzinfo is None:
            when = when.replace(tzinfo=datetime.timezone.utc)
        return max(0, math.ceil(when.timestamp() - time.time()))
    except Exception:  # The header is untrusted; older Pythons raise more than ValueError on bad dates.
        return None


def json_response(url, *, headers=None):
    try:
        result = json.loads(request(url, headers=headers))
        if not isinstance(result, dict):
            raise ValueError()
        return result
    except (ValueError, UnicodeError):
        raise NotificationError('Invalid JSON response') from None


def validate_run(run, repository):
    tag = run.get('head_branch', '')
    sha = run.get('head_sha', '')
    head_repository = run.get('head_repository')
    run_attempt = run.get('run_attempt')
    workflow_path = run.get('path', '').split('@', 1)[0] if isinstance(run.get('path'), str) else ''
    if (workflow_path != '.github/workflows/release.yml'
            or run.get('event') != 'push'
            or run.get('status') != 'completed'
            or run.get('conclusion') != 'success'
            or not isinstance(head_repository, dict)
            or head_repository.get('full_name') != repository
            or not isinstance(tag, str) or not tag.startswith('v') or not STABLE.fullmatch(tag[1:])
            or not isinstance(sha, str) or not re.fullmatch(r'[0-9a-f]{40}', sha)
            or not isinstance(run_attempt, int) or run_attempt < 1):
        raise NotificationError('Expected a successful stable Release tag run in this repository')
    return tag[1:], sha, run_attempt


def previous_version(metadata, version):
    versions = metadata.get('versions', {})
    if version not in versions:
        raise NotificationError('Release version is not published on npm')
    current = tuple(map(int, version.split('.')))
    earlier = [v for v in versions if STABLE.fullmatch(v) and tuple(map(int, v.split('.'))) < current]
    return max(earlier, key=lambda value: tuple(map(int, value.split('.')))) if earlier else None


def published_release(name, version):
    """Return the npm metadata and attestations once the registry lists the release.

    A missing version and transient lookup failures are retried until
    NPM_VISIBILITY_SECONDS have passed, waiting at least as long as a
    Retry-After header asks. Any other failure, and the identity and
    provenance checks that run afterwards, fail closed at once.
    """
    registry = f'{NPM_REGISTRY}/{urllib.parse.quote(name, safe="")}'
    deadline = time.monotonic() + NPM_VISIBILITY_SECONDS
    attempt = 0
    while True:
        try:
            metadata = json_response(registry)
            versions = metadata.get('versions')
            package = versions.get(version) if isinstance(versions, dict) else None
            if not isinstance(package, dict):
                raise NotificationError('Release version is not published on npm', transient=True)
            # Releases published without gitHead are verified through their npm provenance attestation.
            attestation = json_response(attestation_url(name, version)) if package.get('gitHead') is None else {}
            return metadata, attestation
        except NotificationError as error:
            scheduled = NPM_RETRY_DELAYS[min(attempt, len(NPM_RETRY_DELAYS) - 1)]
            delay = max(scheduled, error.retry_after or 0)
            if not error.transient or time.monotonic() + delay > deadline:
                if error.transient and time.monotonic() + scheduled <= deadline:
                    print(f'npm asked to wait {delay}s before retrying {name}@{version}, '
                          'past the npm visibility window; giving up.', file=sys.stderr)
                raise
            print(f'npm does not serve {name}@{version} yet ({error}); retrying in {delay}s.', file=sys.stderr)
            time.sleep(delay)
            attempt += 1


def validate_package(package, name, version, sha):
    if not isinstance(package, dict):
        raise NotificationError('Published package identity does not match the release')
    git_head = package.get('gitHead')
    if (package.get('name') != name
            or package.get('version') != version
            or (git_head is not None and git_head != sha)):
        raise NotificationError('Published package identity does not match the release')


def attestation_url(name, version):
    # The registry writes a scoped name with a lowercase separator: .../attestations/@scope%2fname@1.0.0.
    return f'{NPM_REGISTRY}/-/npm/v1/attestations/{name.replace("/", "%2f")}@{version}'


def package_url(name, version):
    # Provenance subjects are package URLs, which percent-encode a scope's "@": pkg:npm/%40scope/name@1.0.0.
    return f'pkg:npm/{"%40" + name[1:] if name.startswith("@") else name}@{version}'


def validate_attestation(document, name, version, repository, sha, run_id=None, run_attempt=None):
    try:
        integrity = document['dist']['integrity']
        expected_digest = base64.b64decode(integrity.removeprefix('sha512-'), validate=True).hex()
        expected_url = attestation_url(name, version)
        if document['dist'].get('attestations', {}).get('url') != expected_url:
            raise ValueError()
        attestations = document['attestations']
    except (KeyError, AttributeError, ValueError, UnicodeError):
        raise NotificationError('Published package has no valid provenance') from None

    for attestation in attestations if isinstance(attestations, list) else []:
        try:
            payload = json.loads(base64.b64decode(attestation['bundle']['dsseEnvelope']['payload'], validate=True))
            workflow = payload['predicate']['buildDefinition']['externalParameters']['workflow']
            dependencies = payload['predicate']['buildDefinition']['resolvedDependencies']
            invocation = payload['predicate']['runDetails']['metadata']['invocationId']
            subject_matches = any(
                subject.get('name') == package_url(name, version)
                and subject.get('digest', {}).get('sha512') == expected_digest
                for subject in payload['subject'])
            dependency_matches = any(
                dependency.get('digest', {}).get('gitCommit') == sha for dependency in dependencies)
        except (KeyError, TypeError, ValueError, UnicodeError):
            continue
        invocation_matches = run_id is None
        if run_id is not None:
            prefix = f'https://github.com/{repository}/actions/runs/{run_id}/attempts/'
            published_attempt = invocation.removeprefix(prefix)
            invocation_matches = (invocation.startswith(prefix) and published_attempt.isdecimal()
                                  and 0 < int(published_attempt) <= run_attempt)
        if (payload.get('predicateType') == SLSA_V1 and subject_matches and dependency_matches
                and workflow == {'repository': f'https://github.com/{repository}',
                                 'path': '.github/workflows/release.yml', 'ref': f'refs/tags/v{version}'}
                and invocation_matches):
            return
    raise NotificationError('Published package provenance does not match the release')


def validate_published_package(package, attestation, name, version, repository, sha, run_id=None, run_attempt=None):
    validate_package(package, name, version, sha)
    if package.get('gitHead') is None:
        validate_attestation({**package, 'attestations': attestation.get('attestations')}, name, version,
                             repository, sha, run_id, run_attempt)


def text(value, limit):
    return value.encode('utf-8', errors='replace')[:limit].decode('utf-8', errors='ignore') if isinstance(value, str) else ''


def build_payload(repository, version, previous, comparison):
    package, product = PROJECTS[repository][:2]
    commits = []
    commits_for_summary = comparison.get('commits', [])
    if not isinstance(commits_for_summary, list):
        commits_for_summary = []
    for item in commits_for_summary[-80:]:
        author = item.get('author') or {}
        commit = item.get('commit') or {}
        commits.append({
            'sha': text(item.get('sha'), 40),
            'message': text(commit.get('message'), 2000),
            'message_truncated': len((commit.get('message') or '').encode('utf-8')) > 2000,
            'author_name': text((commit.get('author') or {}).get('name'), 150) if author.get('type') != 'Bot' else None,
            'author_login': text(author.get('login'), 100) if author.get('type') == 'User' else None,
        })
    comparison_files = comparison.get('files')
    if not isinstance(comparison_files, list):
        comparison_files = []
    files = sorted((item for item in comparison_files if isinstance(item, dict)),
                   key=lambda item: (item.get('additions') or 0) + (item.get('deletions') or 0), reverse=True)
    url = f'https://github.com/{repository}/compare/v{previous}...v{version}' if previous else None
    return {
        'source': 'github_actions', 'environment': 'prod', 'repository': repository,
        'product': product, 'package': package, 'current_version': version,
        'previous_version': previous, 'current_tag': f'v{version}', 'previous_tag': f'v{previous}' if previous else None,
        'compare_url': url,
        'npm_url': f'https://www.npmjs.com/package/{package}/v/{version}',
        'release_header': f'**{product} {version}**\n\n',
        'full_diff_footer': f'\n\n[Full diff: v{previous} → v{version}]({url})' if previous else '',
        'total_commits': comparison.get('total_commits', len(commits)),
        'included_commits': len(commits),
        'commits_truncated': comparison.get('total_commits', len(commits)) > len(commits),
        'commits': commits,
        'included_files': min(len(files), 40),
        # GitHub caps the file list at 300: never claim an exact total at that boundary.
        'files_truncated': len(files) > 40,
        'files': [{key: text(item.get(key), 1000) if key in ('filename', 'status') else item.get(key, 0)
                   for key in ('filename', 'status', 'additions', 'deletions')} for item in files[:40]],
    }


def latest_comparison(github, base, head):
    comparison_path = f'compare/{base}...{head}?per_page=100'
    comparison = github(comparison_path)
    commits = comparison.get('commits')
    total = comparison.get('total_commits')
    if not isinstance(commits, list) or not isinstance(total, int) or total < len(commits):
        raise NotificationError('Release comparison has invalid commit evidence')
    if total <= 100:
        return comparison
    first_needed = total - 79
    first_page = (first_needed - 1) // 100 + 1
    last_page = (total - 1) // 100 + 1
    selected_page = comparison if first_page == 1 else github(f'{comparison_path}&page={first_page}')
    selected_commits = selected_page.get('commits')
    final_page = selected_page if last_page == first_page else github(f'{comparison_path}&page={last_page}')
    final_commits = final_page.get('commits')
    if not isinstance(selected_commits, list) or not isinstance(final_commits, list):
        raise NotificationError('Release comparison has invalid commit evidence')
    offset = (first_needed - 1) % 100
    commits = selected_commits[offset:]
    if final_page is not selected_page:
        commits += final_commits
    return {**comparison, 'commits': commits[-80:]}


def encode_payload(payload):
    body = json.dumps(payload, ensure_ascii=False, sort_keys=True, separators=(',', ':')).encode('utf-8')
    if len(body) > MAX_PAYLOAD:
        raise NotificationError('Release payload exceeds 256 KiB')
    return body


def validate_webhook(url, secret):
    if (not re.fullmatch(r'https://venture\.infra\.one/api/webhooks/automations/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}', url)
            or not re.fullmatch(r'[A-Za-z0-9_-]{43}', secret)):
        raise NotificationError('Production webhook configuration is missing or invalid')


def signed_headers(secret, repository, version, body, timestamp):
    digest = hmac.new(secret.encode(), str(timestamp).encode() + b'.' + body, hashlib.sha256).hexdigest()
    return {
        'Content-Type': 'application/json',
        'X-Infra-One-Timestamp': str(timestamp),
        'X-Infra-One-Signature': 'sha256=' + digest,
        'Idempotency-Key': f'{PROJECTS[repository].key}-npm-v{version}',
    }


def main():
    repository = os.environ.get('GITHUB_REPOSITORY', '')
    run_id = os.environ.get('RELEASE_RUN_ID', '')
    token = os.environ.get('GH_TOKEN', '')
    if repository not in PROJECTS or not re.fullmatch(r'[1-9][0-9]{0,19}', run_id) or not token:
        raise NotificationError('Repository, release run ID or GitHub token is invalid')
    url = os.environ.get('INFRA_ONE_RELEASE_WEBHOOK_URL', '')
    secret = os.environ.get('INFRA_ONE_RELEASE_WEBHOOK_SECRET', '')
    dry_run = os.environ.get('NOTIFICATION_DRY_RUN') == '1'
    if not dry_run:
        validate_webhook(url, secret)
    headers = {'Authorization': f'Bearer {token}', 'Accept': 'application/vnd.github+json',
               'X-GitHub-Api-Version': '2022-11-28', 'User-Agent': 'infra-one-release-summary'}

    def github(path):
        return json_response(f'https://api.github.com/repos/{repository}/{path}', headers=headers)

    version, sha, run_attempt = validate_run(github(f'actions/runs/{run_id}'), repository)
    if github(f'commits/v{version}').get('sha') != sha:
        raise NotificationError('Release tag no longer matches the successful workflow')
    package_name = PROJECTS[repository].package
    source_name = PROJECTS[repository].source_package or package_name
    package_file = github(f'contents/package.json?ref={sha}')
    try:
        source_package = json.loads(base64.b64decode(package_file['content'], validate=False))
    except (KeyError, ValueError, UnicodeError):
        raise NotificationError('Could not decode the release package manifest') from None
    validate_package(source_package, source_name, version, sha)
    metadata, current_attestation = published_release(package_name, version)
    previous = previous_version(metadata, version)
    versions = metadata['versions']
    current_package = versions[version]
    validate_published_package(current_package, current_attestation, package_name, version, repository, sha, run_id, run_attempt)
    comparison = {'total_commits': 0, 'commits': [], 'files': []}
    if previous:
        previous_sha = github(f'commits/v{previous}').get('sha')
        if not isinstance(previous_sha, str) or not re.fullmatch(r'[0-9a-f]{40}', previous_sha):
            raise NotificationError('Previous release tag has no valid commit')
        previous_package = versions.get(previous)
        if not isinstance(previous_package, dict):
            raise NotificationError('Previous release version is not published on npm')
        previous_attestation = json_response(attestation_url(package_name, previous)) if previous_package.get('gitHead') is None else {}
        validate_published_package(previous_package, previous_attestation, package_name, previous, repository, previous_sha)
        comparison = latest_comparison(github, previous_sha, sha)
        if comparison.get('status') != 'ahead':
            raise NotificationError('Release comparison must advance from the previous published tag')
    payload = build_payload(repository, version, previous, comparison)
    body = encode_payload(payload)
    if dry_run:
        print(f'Validated {repository} v{version}: {len(body)} bytes, {payload["included_commits"]} commits; no webhook sent.')
        return
    request(url, headers=signed_headers(secret, repository, version, body, int(time.time())), body=body)
    print(f'Accepted {PROJECTS[repository].product} {version}.')


if __name__ == '__main__':
    try:
        main()
    except NotificationError as error:
        print(f'Release notification failed: {error}', file=sys.stderr)
        sys.exit(1)
