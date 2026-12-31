import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, waitFor, fireEvent } from '@testing-library/react';
import RulesPage from './RulesPage';

const apiFetch = vi.fn();
const getApiBase = vi.fn().mockReturnValue('');

vi.mock('../api', () => ({
  apiFetch: (...args: unknown[]) => apiFetch(...args),
  getApiBase: () => getApiBase(),
}));

describe('RulesPage Component', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    apiFetch.mockResolvedValue({
      ok: true,
      json: async () => ({
        rules: [
          {
            slug: 'test-inv',
            category: 'invariants',
            title: 'Always test',
            status: 'active',
            importance: 4,
            body: 'Run tests.',
            scope: 'global',
          },
        ],
        count: 1,
      }),
    });
  });

  it('renders the Agent Rules title and rule cards', async () => {
    render(<RulesPage activeBrainId="test-brain" />);
    expect(await screen.findByText('Agent Rules')).toBeTruthy();
    await waitFor(() => {
      expect(screen.getByText('Always test')).toBeTruthy();
    });
    expect(screen.getByTestId('rule-card')).toBeTruthy();
  });

  it('shows error state when API fails', async () => {
    apiFetch.mockResolvedValueOnce({
      ok: false,
      status: 500,
      json: async () => ({ error: 'Failed to load agent rules' }),
    });
    render(<RulesPage activeBrainId="test-brain" />);
    expect(await screen.findByTestId('rules-error')).toBeTruthy();
    expect(screen.getByText(/Failed to load agent rules/i)).toBeTruthy();
  });
});

it('labels scoped rules and saves a fleet edit only to the CAS authority route',async()=>{
  vi.clearAllMocks();
  const shared={slug:'shared',category:'invariants',title:'Shared',status:'active',importance:4,body:'Old.',scope:'global',policyScope:'present-global',editable:true};
  apiFetch.mockResolvedValueOnce({ok:true,json:async()=>({rules:[shared,{...shared,slug:'machine',title:'Local',policyScope:'machine'},{...shared,slug:'repo',title:'Repository',scope:'project',policyScope:undefined}]})});
  render(<RulesPage activeBrainId="fixture"/>);
  expect(await screen.findByText('Present-global authority')).toBeTruthy();
  expect(screen.getByText('Authority host only')).toBeTruthy();expect(screen.getByText('Repository brain')).toBeTruthy();
  apiFetch.mockResolvedValueOnce({ok:true,json:async()=>({revision:'fixture-revision',rules:[shared]})});
  fireEvent.click(screen.getByText('Edit shared rule'));
  const editor=await screen.findByLabelText('Present-global rule wording');fireEvent.change(editor,{target:{value:'New.'}});
  apiFetch.mockResolvedValueOnce({ok:true,json:async()=>({ok:true})});
  apiFetch.mockResolvedValueOnce({ok:true,json:async()=>({revision:'new-fixture-revision',rules:[{...shared,body:'New.'}]})});
  apiFetch.mockResolvedValueOnce({ok:true,json:async()=>({rules:[{...shared,body:'New.'}]})});
  fireEvent.click(screen.getByText('Save at authority'));
  await waitFor(()=>expect(apiFetch).toHaveBeenCalledWith('/api/rules/present-global/shared',expect.objectContaining({method:'PATCH',body:JSON.stringify({body:'New.',expectedRevision:'fixture-revision'})})));
  expect(apiFetch.mock.calls.some(([url])=>String(url).includes('/api/memory/shared'))).toBe(false);
});
