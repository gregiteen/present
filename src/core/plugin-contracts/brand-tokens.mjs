// Owner-declared semantic colors; native Home owns its shared interaction material.
const HEX=/^#[0-9a-fA-F]{6}$/;
const exact=(x,keys)=>x&&typeof x==='object'&&!Array.isArray(x)&&Object.keys(x).length===keys.length&&keys.every(k=>Object.hasOwn(x,k));
const luminance=color=>{const rgb=[1,3,5].map(i=>parseInt(color.slice(i,i+2),16)/255).map(v=>v<=.04045?v/12.92:((v+.055)/1.055)**2.4);return rgb[0]*.2126+rgb[1]*.7152+rgb[2]*.0722;};
export function brandContrast(a,b){if(!HEX.test(a)||!HEX.test(b))return 0;const x=luminance(a),y=luminance(b);return (Math.max(x,y)+.05)/(Math.min(x,y)+.05);}
const modeKeys=['surface','text','primaryInk','accentInk'];
export function validateBrandTokens(b){
 if(b?.tokens===undefined&&b?.logoAlt===undefined)return [];
 const errors=[];const t=b?.tokens;
 if(typeof b?.logoAlt!=='string'||!b.logoAlt.trim()||b.logoAlt.length>100||/[<>\x00-\x1f]/u.test(b.logoAlt)||typeof b?.logo!=='string')errors.push('branding.logoAlt must be concise text for a declared logo');
 if(!exact(t,['version','onPrimary','onAccent','light','dark'])||t.version!==1)return [...errors,'branding.tokens must be the exact version 1 semantic token contract'];
 if(!HEX.test(b.color)||!HEX.test(b.accent)||!HEX.test(t.onPrimary)||!HEX.test(t.onAccent)||brandContrast(b.color,t.onPrimary)<4.5||brandContrast(b.accent,t.onAccent)<4.5)errors.push('branding.tokens filled controls require AA contrast');
 for(const mode of ['light','dark']){
  const row=t[mode];
  if(!exact(row,modeKeys)||!modeKeys.every(k=>HEX.test(row[k]))){errors.push('branding.tokens.'+mode+' must contain exact #rrggbb surface/text/primaryInk/accentInk');continue;}
  if(!modeKeys.slice(1).every(k=>brandContrast(row.surface,row[k])>=4.5))errors.push('branding.tokens.'+mode+' text and accent ink require AA contrast');
 }
 return errors;
}
export function resolveBrandTokens(branding,mode){
 if(!['light','dark'].includes(mode)||!branding?.tokens||validateBrandTokens(branding).length)return null;
 const b=branding,t=b.tokens, row=t[mode];
 // No CSS injection, raw stack or plugin-selectable radius/shadow/animation.
 return Object.freeze({logoAlt:b.logoAlt,primary:b.color,accent:b.accent,onPrimary:t.onPrimary,onAccent:t.onAccent,
  surface:row.surface,text:row.text,primaryInk:row.primaryInk,accentInk:row.accentInk});
}
