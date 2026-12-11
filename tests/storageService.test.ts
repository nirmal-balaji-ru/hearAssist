import test from 'node:test';
import assert from 'node:assert/strict';
import { storageService, CURRENT_STORAGE_SCHEMA_VERSION } from '../src/services/storageService.ts';

function setupMockStorage(initial: Record<string, string> = {}) {
  const store = new Map<string, string>(Object.entries(initial));
  (globalThis as any).localStorage = {
    getItem: (k: string) => (store.has(k) ? store.get(k)! : null),
    setItem: (k: string, v: string) => store.set(k, String(v)),
    removeItem: (k: string) => store.delete(k),
    clear: () => store.clear(),
  };
  return store;
}

test('storageService preserves valid data during v1->v2 migration and filters malformed contacts', () => {
  const store = setupMockStorage({
    pscmr_hearassist_emergency_contacts: JSON.stringify([
      { id: 'c1', name: 'Mom', phone: '+919876543210', relationship: 'Family', isPrimary: true },
      { broken: true },
    ]),
    pscmr_hearassist_user_profile: '{bad json',
  });

  const version = storageService.runMigrations();
  assert.equal(version, CURRENT_STORAGE_SCHEMA_VERSION);
  assert.equal(store.get('pscmr_hearassist_schema_version'), String(CURRENT_STORAGE_SCHEMA_VERSION));

  const contacts = storageService.getContacts();
  assert.equal(contacts.length, 1);
  assert.equal(contacts[0].name, 'Mom');

  // Corrupted profile JSON falls back safely instead of throwing
  const profile = storageService.getUserProfile();
  assert.equal(profile.name, 'User');
});

test('hydrateAndMigrateSecureStorage migrates plaintext localStorage to encrypted vault and preserves data on failure', async () => {
  const store = setupMockStorage({
    pscmr_hearassist_emergency_contacts: JSON.stringify([
      { id: 'c1', name: 'Dad', phone: '+919123456789', relationship: 'Father', isPrimary: true },
    ]),
    pscmr_hearassist_user_profile: JSON.stringify({ name: 'Asha', phone: '+919000000000' }),
  });

  const vaultData = new Map<string, string>();
  const res = await storageService.hydrateAndMigrateSecureStorage({
    isNative: true,
    secureStorage: {
      getItem: async ({ key }) => ({ value: vaultData.get(key) ?? null, found: vaultData.has(key) }),
      setItem: async ({ key, value }) => {
        if (key === 'pscmr_hearassist_user_profile') {
          throw new Error('KEYSTORE_INVALIDATED');
        }
        vaultData.set(key, value);
        return { saved: true };
      },
      removeItem: async ({ key }) => {
        vaultData.delete(key);
        return { removed: true };
      },
    },
  });

  // Contacts migrated to encrypted vault and scrubbed from plaintext localStorage
  assert.ok(res.migratedKeys.includes('pscmr_hearassist_emergency_contacts'));
  assert.equal(store.has('pscmr_hearassist_emergency_contacts'), false);
  assert.ok(vaultData.has('pscmr_hearassist_emergency_contacts'));

  // Failed keystore write preserved plaintext fallback instead of deleting user data
  assert.equal(res.errors.length, 1);
  assert.equal(store.has('pscmr_hearassist_user_profile'), true);
});
