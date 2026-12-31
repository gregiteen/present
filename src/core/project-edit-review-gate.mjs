import fs from 'node:fs';
import path from 'node:path';
import {skillWritePaths} from './skill-write-gate.mjs';

// A malformed .git pointer is not a checkout, and must not hide a real
// repository higher in the path. Accept normal repositories and linked-worktree
// metadata, not a synthetic marker that merely names a nonexistent directory.
function genuineGitMarker(root) {
  try {
    const marker=path.join(root,'.git');
    const stat=fs.statSync(marker);
    let dir=marker;
    if(stat.isFile()){
      if(stat.size>4096)return false;
      const m=/^gitdir: (.+)\r?\n?$/.exec(fs.readFileSync(marker,'utf8'));
      if(!m)return false;
      dir=path.resolve(root,m[1].trim());
    } else if(!stat.isDirectory())return false;
    return fs.statSync(path.join(dir,'HEAD')).isFile() &&
      (fs.existsSync(path.join(dir,'objects')) || fs.existsSync(path.join(dir,'commondir')));
  } catch { return false; }
}
function gitOwner(target) {
  let p=path.resolve(target);
  while(!fs.existsSync(p)&&path.dirname(p)!==p)p=path.dirname(p);
  p=fs.realpathSync(p);
  if(!fs.statSync(p).isDirectory())p=path.dirname(p);
  for(;;) {
    if(genuineGitMarker(p))return p;
    const parent=path.dirname(p);if(parent===p)return null;p=parent;
  }
}
export async function projectEditReviewDecision(call,payload,session,{load}={}) {
  if(call?.tool!=='write')return null;
  const targets=skillWritePaths(call,payload);
  const owners=new Map();
  try {
    for(const target of targets) {
      const owner=gitOwner(target);
      if(owner)owners.set(owner,[...(owners.get(owner)??[]),target]);
    }
    if(!targets.length&&gitOwner(call.cwd??process.cwd())) throw new Error('Write targets were not reported by the harness.');
    if(!owners.size)return {allowed:true,targets};
    if(!session||typeof session!=='string')throw new Error('Actual native session identity required.');
    load??=(await import('./plugin-runtime.mjs')).loadPluginModule;
    for(const [owner,paths] of owners) {
      const mod=await load('project-manager','edit-review',{projectRoot:owner});
      const verdict=await mod.checkEditReview({checkoutPath:owner,sessionId:session,paths});
      if(verdict?.allowed!==true)throw new Error(verdict?.reason??'Missing owner review verdict.');
    }
    return {allowed:true,targets};
  } catch(error) {
    return {allowed:false,targets,reason:'Project Manager edit review: '+error.message};
  }
}
