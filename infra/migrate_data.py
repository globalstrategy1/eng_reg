#!/usr/bin/env python3
"""DynamoDB 작업 기록(결정·개정 사례·조문 검수·반영본)을 다른 계정/리전의 테이블로 그대로 복사합니다.

사용법:
  python3 infra/migrate_data.py --src-profile default --src-region ap-southeast-2 --src-table krx-docs \\
                                --dst-profile company --dst-region ap-northeast-2 --dst-table krx-docs
  (--dry-run 을 붙이면 개수만 셉니다)
같은 키(coll+id)가 대상에 있으면 원본 값으로 덮어씁니다. jobs/ (AI 작업 임시 결과)는 옮기지 않습니다.
aws CLI만 씁니다(boto3 불필요).
"""
import argparse, json, subprocess, sys


def aws(profile, region, *args, stdin=None):
    r = subprocess.run(['aws', '--profile', profile, '--region', region, *args, '--output', 'json'],
                       input=stdin, capture_output=True, text=True)
    if r.returncode:
        sys.exit(r.stderr.strip())
    return json.loads(r.stdout) if r.stdout.strip() else {}


def main():
    ap = argparse.ArgumentParser()
    for side in ('src', 'dst'):
        ap.add_argument(f'--{side}-profile', required=True)
        ap.add_argument(f'--{side}-region', required=True)
        ap.add_argument(f'--{side}-table', default='krx-docs')
    ap.add_argument('--dry-run', action='store_true')
    a = ap.parse_args()

    items, start = [], None
    while True:
        args = ['dynamodb', 'scan', '--table-name', a.src_table]
        if start:
            args += ['--exclusive-start-key', json.dumps(start)]
        page = aws(a.src_profile, a.src_region, *args)
        items += page.get('Items', [])
        start = page.get('LastEvaluatedKey')
        if not start:
            break
    items = [i for i in items if not i['coll']['S'].startswith('jobs')]
    colls = {}
    for i in items:
        c = i['coll']['S'].split('/')[0]
        colls[c] = colls.get(c, 0) + 1
    print(f'원본 {len(items)}건:', ', '.join(f'{k} {v}' for k, v in sorted(colls.items())))
    if a.dry_run:
        return
    for n in range(0, len(items), 25):
        req = {a.dst_table: [{'PutRequest': {'Item': i}} for i in items[n:n + 25]]}
        for _ in range(8):
            r = aws(a.dst_profile, a.dst_region, 'dynamodb', 'batch-write-item', '--request-items', 'file:///dev/stdin', stdin=json.dumps(req))
            req = r.get('UnprocessedItems') or {}
            if not req:
                break
        if req:
            sys.exit('일부 항목을 쓰지 못했습니다. 다시 실행해 주세요.')
    print(f'대상 {a.dst_table}에 {len(items)}건 복사 완료')


if __name__ == '__main__':
    main()
