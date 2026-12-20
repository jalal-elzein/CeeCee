import 'fake-indexeddb/auto';
import { beforeEach, describe, expect, it } from 'vitest';
import { fakeBrowser } from 'wxt/testing/fake-browser';
import { db } from '@/lib/db';
import { curatedEntryId, curatedGroupId } from './curated';
import { applyCuratedSeed } from './curated-seeding';
import { neverPromote } from './promotion';
import { addTermNow, listAllTerms, removeTerm, renameTerm, restoreTerm, setTermAliases, setTermCategory } from './vocabulary';

const PYTORCH = curatedEntryId('PyTorch');
const AWS = curatedEntryId('AWS');
const EC2 = curatedEntryId('EC2');
const FRAMEWORKS = curatedGroupId('Deep learning frameworks');

const entry = (id: string) => db.taxonomyEntries.get(id);
const termNamed = async (name: string) => (await listAllTerms()).find((term) => term.name === name);

beforeEach(async () => {
  fakeBrowser.reset();
  await Promise.all(db.tables.map((table) => table.clear()));
  await applyCuratedSeed();
});

describe('listAllTerms', () => {
  it('lists every term whatever its source, with where it stands', async () => {
    await addTermNow('LanceDB', 'tool');
    await db.taxonomyEntries.add({ id: 'seen', canonicalName: 'Mage', category: null, aliases: [], source: 'promoted', status: 'candidate', occurrenceCount: 2, firstSeenAt: 0, versionAdded: 1, groupIds: [], satisfiesIds: [] });

    expect(await termNamed('PyTorch')).toMatchObject({ source: 'curated', state: 'active', category: 'tool', groups: ['Deep learning frameworks'] });
    expect(await termNamed('LanceDB')).toMatchObject({ source: 'user', state: 'active' });
    expect(await termNamed('Mage')).toMatchObject({ state: 'candidate', category: null, postings: 2 });
  });
});

describe('renameTerm', () => {
  it('renames, keeping the old name as another spelling', async () => {
    await renameTerm(PYTORCH, 'Torch');
    expect(await entry(PYTORCH)).toMatchObject({ canonicalName: 'Torch', userEdited: true });
    expect((await entry(PYTORCH))!.aliases).toContain('PyTorch');
  });

  it('just renames when only the capitals change, or the new name was already a spelling', async () => {
    await renameTerm(EC2, 'ec2');
    expect((await entry(EC2))!.aliases).not.toContain('EC2');
    await renameTerm(EC2, 'Amazon EC2');
    expect(await entry(EC2)).toMatchObject({ canonicalName: 'Amazon EC2' });
    expect((await entry(EC2))!.aliases).not.toContain('Amazon EC2');
  });

  it('refuses a name another term already has', async () => {
    await expect(renameTerm(PYTORCH, 'aws')).rejects.toThrow('“aws” already belongs to “AWS”.');
    await expect(renameTerm(PYTORCH, '  ')).rejects.toThrow();
  });
});

describe('setTermAliases', () => {
  it('replaces the spellings, dropping duplicates and the name itself', async () => {
    await setTermAliases(PYTORCH, ['Torch', 'torch', 'PyTorch', ' Py Torch ']);
    expect((await entry(PYTORCH))!.aliases).toEqual(['Torch', 'Py Torch']);
  });

  it('refuses a spelling another term already has', async () => {
    await expect(setTermAliases(PYTORCH, ['Amazon EC2'])).rejects.toThrow('already belongs to “EC2”');
  });
});

describe('setTermCategory', () => {
  it('changes the kind, leaving groups of the old kind', async () => {
    await setTermCategory(PYTORCH, 'domain');
    expect(await entry(PYTORCH)).toMatchObject({ category: 'domain', groupIds: [], userEdited: true });
  });
});

describe('removeTerm and restoreTerm', () => {
  it('removes any term: it stops matching, leaves its groups and links, and won’t be learned again', async () => {
    await removeTerm(AWS);
    expect(await entry(AWS)).toMatchObject({ status: 'candidate', groupIds: [], satisfiesIds: [], userEdited: true });
    expect((await entry(EC2))!.satisfiesIds).not.toContain(AWS);
    expect(await neverPromote.getValue()).toContain('AWS');
    expect((await termNamed('AWS'))!.state).toBe('removed');
  });

  it('restores a removed term, and adds a candidate once it has a kind', async () => {
    await removeTerm(PYTORCH);
    await restoreTerm(PYTORCH);
    expect(await entry(PYTORCH)).toMatchObject({ status: 'active', category: 'tool' });
    expect(await neverPromote.getValue()).not.toContain('PyTorch');

    await db.taxonomyEntries.add({ id: 'seen', canonicalName: 'Mage', category: null, aliases: [], source: 'promoted', status: 'candidate', occurrenceCount: 2, firstSeenAt: 0, versionAdded: 1, groupIds: [], satisfiesIds: [] });
    await expect(restoreTerm('seen')).rejects.toThrow(/Choose what kind/);
    await restoreTerm('seen', 'tool');
    expect(await entry('seen')).toMatchObject({ status: 'active', category: 'tool' });
  });
});

describe('edits and the built-in vocabulary', () => {
  it('survive the built-in vocabulary being applied again', async () => {
    await renameTerm(PYTORCH, 'Torch');
    await setTermCategory(PYTORCH, 'domain');
    await removeTerm(AWS);

    await applyCuratedSeed();

    expect(await entry(PYTORCH)).toMatchObject({ canonicalName: 'Torch', category: 'domain' });
    expect(await entry(AWS)).toMatchObject({ status: 'candidate' });
    // Untouched terms are still the seed's.
    expect(await entry(EC2)).toMatchObject({ status: 'active', canonicalName: 'EC2' });
    expect((await entry(curatedEntryId('TensorFlow')))!.groupIds).toContain(FRAMEWORKS);
  });
});
