import { TestBed } from '@angular/core/testing';

import { ConfigService } from '../config/config.service';
import { FetchService } from './fetch.service';
import { LibraryApiService } from './library-api.service';

describe('LibraryApiService', () => {
  const scope = { scope_id: 'billing', metadata: [{ key: 'client', value: 'acme' }] };
  const skill = { name: 'n', description: 'd', content: 'c', scope };
  const memory = { text: 't', tag: null, scope };
  const answer = {};

  let api: LibraryApiService;
  let fetchSpy: jasmine.Spy;

  beforeEach(() => {
    fetchSpy = jasmine.createSpy('fetch').and.resolveTo(answer);
    TestBed.configureTestingModule({
      providers: [
        { provide: FetchService, useValue: { fetch: fetchSpy } },
        { provide: ConfigService, useValue: { api: 'http://api' } },
      ],
    });
    api = TestBed.inject(LibraryApiService);
  });

  const json = (method: string, body: unknown) => ({
    method,
    body: JSON.stringify(body),
    headers: { 'Content-Type': 'application/json' },
  });

  it('reads the lists and a record silently', async () => {
    await api.listSkills();
    await api.listMemories();
    await api.get('memories', 'm-1');

    expect(fetchSpy.calls.allArgs().map(([request]) => request)).toEqual([
      { url: 'http://api/library/skills', silent: true },
      { url: 'http://api/library/memories', silent: true },
      { url: 'http://api/library/memories/m-1', silent: true },
    ]);
  });

  it('returns what the server answers', async () => {
    expect(await api.get('skills', 's-1')).toBe(answer as never);
  });

  it('encodes the id', async () => {
    await api.get('skills', 'a/b?c');
    expect(fetchSpy).toHaveBeenCalledOnceWith({
      url: 'http://api/library/skills/a%2Fb%3Fc',
      silent: true,
    });
  });

  it('creates a record silently', async () => {
    await api.create('skills', { ...skill, shared: true });
    expect(fetchSpy).toHaveBeenCalledOnceWith({
      url: 'http://api/library/skills',
      options: json('POST', { ...skill, shared: true }),
      silent: true,
    });
  });

  it('updates a record silently, with the version it was read at', async () => {
    await api.update('memories', 'm-1', { ...memory, expected_version: 3 });
    expect(fetchSpy).toHaveBeenCalledOnceWith({
      url: 'http://api/library/memories/m-1',
      options: json('PUT', { ...memory, expected_version: 3 }),
      silent: true,
    });
  });

  it('deletes a record, and lets the toast report a failure', async () => {
    await api.delete('skills', 's-1');
    expect(fetchSpy).toHaveBeenCalledOnceWith({
      url: 'http://api/library/skills/s-1',
      options: { method: 'DELETE' },
    });
  });

  it('lists the versions of a record silently', async () => {
    await api.listVersions('skills', 's-1');
    expect(fetchSpy).toHaveBeenCalledOnceWith({
      url: 'http://api/library/skills/s-1/versions',
      silent: true,
    });
  });

  it('restores a version silently, with the version it was read at', async () => {
    await api.restore('memories', 'm-1', { version: 2, expected_version: 5 });
    expect(fetchSpy).toHaveBeenCalledOnceWith({
      url: 'http://api/library/memories/m-1/restore',
      options: json('POST', { version: 2, expected_version: 5 }),
      silent: true,
    });
  });

  it('exports the skills as a file, silently', async () => {
    await api.exportSkills();
    expect(fetchSpy).toHaveBeenCalledOnceWith({
      url: 'http://api/library/skills/export',
      responseType: 'blob',
      silent: true,
    });
  });

  it('imports a file as the body, silently, personal unless asked otherwise', async () => {
    const file = new Blob(['x'], { type: 'application/json' });
    const options = {
      method: 'POST',
      body: file,
      headers: { 'Content-Type': 'application/octet-stream' },
    };
    await api.importSkills(file);
    await api.importSkills(file, true);

    expect(fetchSpy.calls.allArgs().map(([request]) => request)).toEqual([
      {
        url: 'http://api/library/skills/import?shared=false',
        options,
        silent: true,
      },
      {
        url: 'http://api/library/skills/import?shared=true',
        options,
        silent: true,
      },
    ]);
  });
});
