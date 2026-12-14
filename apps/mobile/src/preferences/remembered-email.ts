import AsyncStorage from '@react-native-async-storage/async-storage';

// An explicit device preference, separate from authentication session storage.
export const REMEMBERED_EMAIL_KEY = 'memy.login.remembered-email.v1';
type Storage = Pick<typeof AsyncStorage, 'getItem' | 'setItem' | 'removeItem'>;
export const isLoginEmail = (value: unknown): value is string => typeof value === 'string' && value.length <= 254 &&
  value === value.trim() && /^[^\s@<>()[\]{}"',:;\\]+@[^\s@<>()[\]{}"',:;\\]+\.[^\s@<>()[\]{}"',:;\\]+$/.test(value) &&
  !/[\u0000-\u001f\u007f]/.test(value);

function bounded<T>(work: Promise<T>): Promise<T> {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('Email preference unavailable.')), 2500);
    work.then(value => { clearTimeout(timer); resolve(value); }, () => {
      clearTimeout(timer); reject(new Error('Email preference unavailable.'));
    });
  });
}

export function createRememberedEmailStore(storage: Storage = AsyncStorage) {
  let queue = Promise.resolve();
  return {
    async read(): Promise<string | null> {
      try {
        const value = await bounded(Promise.resolve().then(() => storage.getItem(REMEMBERED_EMAIL_KEY)));
        return isLoginEmail(value) ? value : null;
      } catch { return null; }
    },
    write(email: string | null): Promise<boolean> {
      if (email !== null && !isLoginEmail(email)) return Promise.resolve(false);
      // Serialize actual writes, including after a timeout: a delayed old save
      // must not arrive after an explicit request to forget the address.
      const work = queue.then(() => email === null ? storage.removeItem(REMEMBERED_EMAIL_KEY)
        : storage.setItem(REMEMBERED_EMAIL_KEY, email));
      queue = work.then(() => undefined, () => undefined);
      return bounded(work).then(() => true, () => false);
    },
  };
}

export const rememberedEmailStore = createRememberedEmailStore();
