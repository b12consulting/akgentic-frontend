import { conditionsInUse } from './library-conditions';

describe('conditionsInUse', () => {
  it('gives each scope id once, with its exact case, and no blank one', () => {
    const { scopeIds } = conditionsInUse([
      { scope_id: 'ACME', metadata: [] },
      { scope_id: '', metadata: [] },
      { scope_id: 'acme', metadata: [] },
      { scope_id: 'ACME', metadata: [] },
    ]);
    expect(scopeIds).toEqual(['ACME', 'acme']);
  });

  it('gives each key once, with its own values', () => {
    const { metadata } = conditionsInUse([
      {
        scope_id: '',
        metadata: [
          { key: 'client', value: 'ACME' },
          { key: 'case', value: '42' },
        ],
      },
      { scope_id: '', metadata: [{ key: 'client', value: 'acme' }] },
      { scope_id: '', metadata: [{ key: 'client', value: 'ACME' }] },
    ]);
    expect([...metadata]).toEqual([
      ['client', ['ACME', 'acme']],
      ['case', ['42']],
    ]);
  });
});
