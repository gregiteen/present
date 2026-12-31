import { describe,it,expect } from 'vitest';
import {validateBrandTokens,resolveBrandTokens} from './brand-tokens.mjs';
import {validateManifestContract} from './manifest.mjs';
const sample={name:'Example',logo:'ui/logo.svg',logoAlt:'Example logo',color:'#164347',accent:'#95d5cb',font:'system',tokens:{version:1,onPrimary:'#ffffff',onAccent:'#16191d',light:{surface:'#edf0f2',text:'#30363c',primaryInk:'#164347',accentInk:'#325d55'},dark:{surface:'#292b30',text:'#eceef0',primaryInk:'#9ad6ce',accentInk:'#95d5cb'}}};
describe('semantic owner brand tokens',()=>{
 it('accepts a valid explicit dual-mode brand and resolves only safe semantic keys',()=>{expect(validateBrandTokens(sample)).toEqual([]);expect(resolveBrandTokens(sample,'light')).toMatchObject({logoAlt:'Example logo',primary:sample.color,surface:sample.tokens.light.surface});expect(resolveBrandTokens(sample,'dark').surface).toBe('#292b30');});
 it('preserves legacy manifests without inventing identities',()=>{expect(validateBrandTokens({color:'#ff0000'})).toEqual([]);expect(resolveBrandTokens({color:'#ff0000'},'light')).toBeNull();});
 it('rejects untrusted fields, CSS tokens and stale conflicting foreground',()=>{for(const change of [b=>b.tokens.radius='pill',b=>b.tokens.light.text='red; color:black',b=>b.logoAlt='<img>',b=>b.tokens.light.text=b.tokens.light.surface,b=>b.color=b.tokens.onPrimary]){const b=structuredClone(sample);change(b);expect(validateBrandTokens(b).length).toBeGreaterThan(0);expect(resolveBrandTokens(b,'light')).toBeNull();}});
 it('routes invalid brand through manifest contract',()=>{const b=structuredClone(sample);b.tokens.light.text=b.tokens.light.surface;expect(validateManifestContract({branding:b}).errors.join(' ')).toContain('branding.tokens.light');});
});
