"""Run M1 + M2 draft SQL offline in disposable PGlite workspaces."""
import argparse
import json
import os
from pathlib import Path
import re
import shutil
import subprocess
from tempfile import TemporaryDirectory


def main():
    parser=argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--node-modules',type=Path,required=True,help='Existing pinned supabase/tests/node_modules')
    parser.add_argument('--output',type=Path,required=True)
    args=parser.parse_args()
    root=Path(__file__).resolve().parents[2]
    dependency=args.node_modules.resolve(strict=True)
    package=json.loads((dependency/'@electric-sql/pglite/package.json').read_text())
    assert package['version']=='0.5.10','Use the repository-pinned PGlite version'
    out=args.output.resolve();out.mkdir(parents=True,exist_ok=True)
    guard=root/'backend/scripts/m2_offline/node_guard.cjs'
    env={k:v for k,v in os.environ.items() if k in {'PATH','LANG','LC_ALL','TMPDIR','SYSTEMROOT','WINDIR'}}
    env.update({'MEMY_M2_SQL_OFFLINE':'1','NODE_OPTIONS':'--require='+str(guard)})
    node=shutil.which('node')
    assert node,'Node.js is required'
    subprocess.run([node,'-e',"if(globalThis.__MEMY_M2_SQL_NETWORK_BLOCKED!==true)throw Error('Offline guard absent')"],env=env,check=True)
    results={}
    with TemporaryDirectory(prefix='m2-sql-',dir=out) as name:
        workspace=Path(name)
        for folder in ('supabase/tests','supabase/migrations','supabase/scripts','docs/milestone2/day1','docs/milestone2/day2','docs/milestone2/day3','docs/milestone2/day4'):
            destination=workspace/folder;destination.mkdir(parents=True)
            for source in (root/folder).iterdir():
                if source.is_file() and source.suffix in {'.sql','.mjs','.json'}:
                    shutil.copyfile(source,destination/source.name)
        (workspace/'supabase/tests/node_modules').symlink_to(dependency,target_is_directory=True)
        # The documentation proof uses createRequire and can share the same cache.
        env['NODE_PATH']=str(dependency)
        runs={'sql-m1':sorted(p for p in (workspace/'supabase/tests').glob('*.test.mjs') if not p.name.startswith('m2-')),
              'sql-m2':[workspace/'supabase/tests/m2-media.test.mjs'],
              'sql-m2-day3':[workspace/'supabase/tests/m2-pdf-cleanup.test.mjs'],
              'sql-m2-day4':[workspace/'supabase/tests/m2-final-acceptance.test.mjs'],
              'sql-m2-draft':[workspace/'docs/milestone2/day1/schema.test.mjs']}
        for label,paths in runs.items():
            with (out/(label+'.log')).open('w') as log:
                result=subprocess.run([node,'--test','--test-reporter=tap',*map(str,paths)],
                    cwd=workspace,env=env,stdout=log,stderr=subprocess.STDOUT)
            content=(out/(label+'.log')).read_text()
            counts={field:int(value) for field,value in re.findall(r'^# (tests|pass|fail|skipped|cancelled|todo) (\d+)$',content,re.M)}
            results[label]={'exit_code':result.returncode,**counts}
    results['external_network_blocked']=True
    results['hosted_database_used']=False
    results['engine']='PGlite 0.5.10; local Auth/Storage primitives only'
    (out/'sql-verification.json').write_text(json.dumps(results,indent=2)+'\n')
    print(json.dumps(results))
    return int(any(result['exit_code']!=0 for result in results.values() if isinstance(result,dict)))


if __name__=='__main__':
    raise SystemExit(main())
