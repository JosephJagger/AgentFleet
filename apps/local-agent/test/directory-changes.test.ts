import test from 'node:test';
import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {mkdtemp,writeFile,rm,symlink,mkdir} from 'node:fs/promises';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {resolveProject} from '../src/projects.js';
import {readDirectoryChanges} from '../src/directory-changes.js';

test('explicit directory preview reads staged, working and untracked files without executing diff drivers or changing Git',async t=>{
 const root=await mkdtemp(join(tmpdir(),'directory-preview-'));t.after(()=>rm(root,{recursive:true,force:true}));
 const git=(...args:string[])=>execFileSync('git',['-C',root,...args],{stdio:'pipe'}).toString();
 git('init');git('config','user.email','test@example.test');git('config','user.name','Test');
 await writeFile(join(root,'tracked'),'before\n');await writeFile(join(root,'delete'),'delete');git('add','.');git('commit','-m','initial');
 await writeFile(join(root,'tracked'),'staged\n');git('add','tracked');await writeFile(join(root,'tracked'),'after\n');await rm(join(root,'delete'));
 await writeFile(join(root,'new'),'new content');await writeFile(join(root,'.env'),'secret');await writeFile(join(root,'binary'),Buffer.from([0,1]));
 await symlink('/etc/passwd',join(root,'link'));
 git('config','diff.external','this-command-must-not-run');
 const before=git('status','--porcelain=v1','-z');const index=git('ls-files','--stage');
 const project=await resolveProject(root,'test');const result=await readDirectoryChanges(project,root);
 const files=result.files as Array<{path:string;diff?:string;unavailable?:string}>;
 assert.match(files.find(f=>f.path==='tracked')!.diff!,/\+staged/);assert.match(files.find(f=>f.path==='tracked')!.diff!,/-staged/);assert.match(files.find(f=>f.path==='tracked')!.diff!,/\+after/);assert.match(files.find(f=>f.path==='delete')!.diff!,/-delete/);
 assert.match(files.find(f=>f.path==='new')!.diff!,/new content/);assert.equal(files.find(f=>f.path==='.env')?.diff,undefined);assert.equal(files.find(f=>f.path==='binary')?.diff,undefined);assert.equal(files.find(f=>f.path==='link')?.diff,undefined);
 assert.equal(JSON.stringify(result).includes('secret'),false);assert.equal(git('status','--porcelain=v1','-z'),before);assert.equal(git('ls-files','--stage'),index);
 await assert.rejects(readDirectoryChanges(project,tmpdir()));
 await mkdir(join(root,'sub'));await writeFile(join(root,'sub','only'),'inside');
 const subset=await readDirectoryChanges(project,join(root,'sub'));assert.deepEqual((subset.files as {path:string}[]).map(f=>f.path),['sub/only']);
});

test('preview bounds large directories and handles unborn repositories',async t=>{
 const root=await mkdtemp(join(tmpdir(),'directory-preview-'));t.after(()=>rm(root,{recursive:true,force:true}));execFileSync('git',['-C',root,'init'],{stdio:'pipe'});
 for(let i=0;i<60;i++)await writeFile(join(root,`file${i}`),'text');
 const result=await readDirectoryChanges(await resolveProject(root,'test'),root);
 assert.equal(result.limited,true);assert.equal((result.files as unknown[]).length,50);assert.ok(JSON.stringify(result).length<512000);
});
