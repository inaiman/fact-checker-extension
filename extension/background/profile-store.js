const storageKey = 'providerProfiles';

export const providerNames = new Map([['exa', 'Exa'], ['linkup', 'Linkup']]);

export function setupState(profiles, selectedId) {
  if (!profiles.length) return 'empty';
  const active = profiles.find(p => p.id === selectedId);
  if (active) {
    if (!providerNames.has(active.providerId)) return 'unsupported';
    return active.hasApiKey ? 'configured' : 'missing-key';
  }
  const choices = profiles.filter(p => providerNames.has(p.providerId));
  if (!choices.length) return 'unsupported';
  return choices.some(p => p.hasApiKey) ? 'select' : 'key-and-select';
}

export function isEligibleFallbackProfile(profile, primaryProviderId) {
  return Boolean(primaryProviderId && profile?.hasApiKey &&
    profile.providerId !== primaryProviderId &&
    ['exa', 'linkup'].includes(profile.providerId));
}

function automaticFallbackSettings(state) {
  return state.automaticFallback ?? { enabled: false, profileId: null };
}

function profileMetadata({ id, displayName, providerId, apiKey }) {
  return { id, displayName, providerId, hasApiKey: Boolean(apiKey?.trim()) };
}

export async function createProfileStore(local = chrome.storage.local) {
  await local.setAccessLevel({ accessLevel: 'TRUSTED_CONTEXTS' });

  // The background worker owns one store. Serialize its read-modify-write operations.
  let pendingWrite = Promise.resolve();

  async function readState() {
    const stored = await local.get(storageKey);
    const state = stored[storageKey];
    if (state === undefined) return { profiles: [], selectedId: null };
    const fallback = state?.automaticFallback;
    if (!Array.isArray(state?.profiles) ||
        (fallback !== undefined && (typeof fallback?.enabled !== 'boolean' ||
          (fallback.profileId != null && typeof fallback.profileId !== 'string'))) ||
        (state.selectedId != null && typeof state.selectedId !== 'string') ||
        state.profiles.some(p => !p?.id || typeof p.id !== 'string' ||
          typeof p.providerId !== 'string' || (p.apiKey != null && typeof p.apiKey !== 'string'))) {
      throw new Error('Unreadable profiles.');
    }
    return state;
  }

  function updateState(update) {
    const operation = pendingWrite.then(async () => {
      const state = await readState();
      const result = update(state);
      if (result?.ok !== false) await local.set({ [storageKey]: state });
      return result;
    });
    pendingWrite = operation.catch(() => {});
    return operation;
  }

  async function readAfterWrites() {
    await pendingWrite;
    return readState();
  }

  function requireProfile(state, id) {
    const profile = state.profiles.find(entry => entry.id === id);
    if (!profile) throw new Error('Profile not found.');
    return profile;
  }

  async function settingsSnapshot() {
    const state = await readAfterWrites();
    return {
      profiles: state.profiles.map(profileMetadata),
      selectedId: state.selectedId ?? null,
      automaticFallback: automaticFallbackSettings(state),
    };
  }

  return {
    settingsSnapshot,
    async setupStatus() {
      try {
        const { profiles, selectedId } = await settingsSnapshot();
        return setupState(profiles, selectedId);
      } catch {
        return 'unknown';
      }
    },

    async createFirstProfile(providerId, apiKey) {
      if (!providerNames.has(providerId) || typeof apiKey !== 'string' || !apiKey.trim()) {
        return { ok: false, code: 'invalid-input' };
      }
      return updateState(state => {
        if (state.profiles.length) return { ok: false, code: 'profiles-exist' };
        const profile = {
          id: crypto.randomUUID(), displayName: providerNames.get(providerId),
          providerId, apiKey: apiKey.trim(),
        };
        state.profiles.push(profile);
        state.selectedId = profile.id;
        state.automaticFallback = { enabled: false, profileId: null };
        return { ok: true, profile: profileMetadata(profile) };
      });
    },

    async listProfiles() {
      const state = await readAfterWrites();
      return state.profiles.map(profileMetadata);
    },

    async getSelectedProfile() {
      const state = await readAfterWrites();
      const profile = state.profiles.find(entry => entry.id === state.selectedId);
      return profile ? profileMetadata(profile) : undefined;
    },

    async getProfile(id) {
      const state = await readAfterWrites();
      return profileMetadata(requireProfile(state, id));
    },

    async getAutomaticFallback() {
      return automaticFallbackSettings(await readAfterWrites());
    },

    // Background only. Read consent, eligibility, and the credential together.
    async getAutomaticFallbackProfile(profileId, primaryProviderId) {
      const state = await readAfterWrites();
      const settings = automaticFallbackSettings(state);
      if (settings.enabled !== true || settings.profileId !== profileId) return undefined;
      const profile = state.profiles.find(entry => entry.id === profileId);
      if (profile && isEligibleFallbackProfile(profileMetadata(profile), primaryProviderId)) {
        return profile;
      }
    },

    // Background only. Prefer the configured fallback profile when it matches the provider.
    async getConfiguredProviderProfile(providerId) {
      const state = await readAfterWrites();
      const profiles = state.profiles.filter(profile => profile.providerId === providerId && profile.apiKey);
      const { enabled, profileId } = automaticFallbackSettings(state);
      const preferred = enabled === true ? profiles.find(profile => profile.id === profileId) : undefined;
      return preferred ?? profiles[0];
    },

    async saveAutomaticFallback({ enabled, profileId }) {
      if (typeof enabled !== 'boolean') throw new TypeError('An opt-in choice is required.');
      return updateState(state => {
        if (enabled) {
          const primary = requireProfile(state, state.selectedId);
          const alternative = requireProfile(state, profileId);
          if (!isEligibleFallbackProfile(profileMetadata(alternative), primary.providerId)) {
            throw new Error('An eligible alternative is required.');
          }
        }
        state.automaticFallback = { enabled, profileId: enabled ? profileId : null };
        return state.automaticFallback;
      });
    },

    async saveProfile({ id, displayName, providerId }) {
      if (typeof displayName !== 'string' || !displayName.trim()) {
        throw new TypeError('A profile name is required.');
      }
      if (typeof providerId !== 'string' || !providerId.trim()) {
        throw new TypeError('A provider identifier is required.');
      }
      return updateState(state => {
        const profile = id === undefined
          ? { id: crypto.randomUUID(), providerId }
          : requireProfile(state, id);
        if (profile.providerId !== providerId) {
          throw new Error('Create a new profile to use a different provider.');
        }
        profile.displayName = displayName.trim();
        if (id === undefined) state.profiles.push(profile);
        return profileMetadata(profile);
      });
    },

    async selectProfile(id) {
      return updateState(state => {
        const profile = requireProfile(state, id);
        state.selectedId = profile.id;
        return profileMetadata(profile);
      });
    },

    // Background use only. UI responses use profileMetadata.
    async getApiKey(id) {
      const state = await readAfterWrites();
      return requireProfile(state, id).apiKey;
    },

    async setApiKey(id, apiKey) {
      if (typeof apiKey !== 'string' || !apiKey.trim()) {
        throw new TypeError('An API key is required.');
      }
      return updateState(state => {
        const profile = requireProfile(state, id);
        profile.apiKey = apiKey.trim();
        return profileMetadata(profile);
      });
    },

    async deleteApiKey(id) {
      return updateState(state => {
        const profile = requireProfile(state, id);
        delete profile.apiKey;
        return profileMetadata(profile);
      });
    },
  };
}
