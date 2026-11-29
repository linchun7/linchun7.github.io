import argparse
import re
import subprocess
import sys
PATHS = ('tools/chatgpt_price_comparison', '.github/workflows/*chatgpt*.yml')
def compare_project(base, head, cwd=None):
    if not all(isinstance(ref,str) and re.fullmatch(r'[a-f0-9]{40}',ref) for ref in (base,head)):
        raise ValueError('expected exact 40-character commit SHAs')
    for ref in (base,head):
        result = subprocess.run(['git','cat-file','-e',ref+'^{commit}'],cwd=cwd,capture_output=True,text=True)
        if result.returncode != 0: raise RuntimeError('required comparison commit is unavailable: '+ref)
    result = subprocess.run(['git','diff','--quiet',base,head,'--',*PATHS],cwd=cwd,capture_output=True,text=True)
    if result.returncode not in (0,1): raise RuntimeError('git diff failed: '+result.stderr.strip()[:400])
    return result.returncode
ICLOUD_GENERATED = frozenset({
    'tools/icloud_price_comparison/data/minimum-history.json',
    'tools/icloud_price_comparison/data/prices.json',
    'tools/icloud_price_comparison/data/run-log.json',
    'tools/icloud_price_comparison/index.html',
})


def allow_icloud_generated_advance(base, head, cwd=None):
    if not all(isinstance(ref, str) and re.fullmatch(r'[a-f0-9]{40}', ref) for ref in (base, head)):
        raise ValueError('expected exact 40-character commit SHAs')
    if base == head:
        return False
    ancestry = subprocess.run(['git', 'merge-base', '--is-ancestor', base, head],
                              cwd=cwd, capture_output=True)
    if ancestry.returncode != 0:
        return False
    changes = subprocess.run(['git', 'diff', '--no-renames', '--name-only', '-z', base, head],
                             cwd=cwd, capture_output=True, check=True)
    paths = {p.decode('utf-8', errors='strict') for p in changes.stdout.split(b'\0') if p}
    return bool(paths) and paths <= ICLOUD_GENERATED


def main():
    parser = argparse.ArgumentParser(description='Exit 0 unchanged; 1 changed; 2 comparison failed')
    parser.add_argument('--base',required=True)
    parser.add_argument('--head',required=True)
    parser.add_argument('--allow-icloud-generated-advance', action='store_true')
    args = parser.parse_args()
    try:
        if args.allow_icloud_generated_advance:
            return 0 if allow_icloud_generated_advance(args.base, args.head) else 1
        return compare_project(args.base, args.head)
    except (ValueError, RuntimeError, OSError, subprocess.CalledProcessError) as error:
        print(str(error),file=sys.stderr)
        return 2
if __name__ == '__main__': sys.exit(main())
