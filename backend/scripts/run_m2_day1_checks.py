"""Run the backend regression with no inherited credentials or external network."""
import argparse
import json
import os
from pathlib import Path
import subprocess
import sys
from datetime import datetime, timezone


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--output', type=Path, required=True)
    parser.add_argument('--phase', choices=('baseline', 'focused', 'final'), required=True)
    parser.add_argument('--tests', nargs='*', default=[], help='Optional pytest paths')
    parser.add_argument('--dependency-path', type=Path, action='append', default=[],
                        help='Optional isolated directory of pinned test dependencies')
    parser.add_argument('--node-modules',type=Path,help='Pinned PGlite dependencies for local M2 API integration')
    args = parser.parse_args()
    root = Path(__file__).resolve().parents[1]
    assert not (root / '.env').exists() and not (root / '.private').exists(), 'Use the isolated checkout'
    out = args.output.resolve()
    out.mkdir(parents=True, exist_ok=True)
    env = {k:v for k,v in os.environ.items() if k in {
        'PATH', 'LANG', 'LC_ALL', 'LC_CTYPE', 'TMPDIR', 'SYSTEMROOT', 'WINDIR', 'USER', 'LOGNAME',
    }}
    paths = [root / 'scripts/m2_offline', root]
    paths.extend(path.resolve(strict=True) for path in args.dependency_path)
    env.update({'MEMY_M2_OFFLINE': '1', 'PYTHONDONTWRITEBYTECODE': '1',
                'PYTHONPATH': os.pathsep.join(map(str, paths))})
    if args.node_modules:
        env['MEMY_PGLITE_NODE_MODULES']=str(args.node_modules.resolve(strict=True))
    guard_check = '''import sitecustomize, socket, sys
blocked = 0
for event,args in (("socket.connect",(None,("198.51.100.1",443))),
                   ("socket.bind",(None,("0.0.0.0",8000))),
                   ("socket.getaddrinfo",("example.invalid",443,0,0,0)),
                   ("socket.sendto",(None,("198.51.100.1",443)))):
    try: sys.audit(event,*args)
    except PermissionError: blocked += 1
assert blocked == 4
'''
    subprocess.run([sys.executable, '-c', guard_check], cwd=root, env=env, check=True)
    cmd = [sys.executable, '-m', 'pytest', '-q', '--tb=short',
           '--junitxml=' + str(out / (args.phase + '-junit.xml')),
           '--basetemp=' + str(out / (args.phase + '-pytest-temp')),
           '-o', 'cache_dir=' + str(out / (args.phase + '-pytest-cache'))]
    cmd.extend(args.tests)
    with (out / (args.phase + '-pytest.log')).open('w') as log:
        result = subprocess.run(cmd, cwd=root, env=env, stdout=log, stderr=subprocess.STDOUT)
    report = {'phase': args.phase, 'exit_code': result.returncode,
              'checked_utc': datetime.now(timezone.utc).isoformat(),
              'external_network_blocked': True, 'inherited_credentials_removed': True,
              'ignored_live_config_absent': True}
    (out / (args.phase + '-runner.json')).write_text(json.dumps(report, indent=2) + '\n')
    print(json.dumps(report))
    return result.returncode


if __name__ == '__main__':
    raise SystemExit(main())
