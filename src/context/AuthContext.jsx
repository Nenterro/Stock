import React, { createContext, useContext, useState, useEffect } from 'react';
import PocketBase, { BaseAuthStore } from 'pocketbase';
import { pb, connectPocketBase, forgetSettingsRecord } from '../store/sync';
import { clearAll } from '../store/db';
import { lockSession } from '../utils/crypto';
import localforage from 'localforage';

const AuthContext = createContext(null);

export function AuthProvider({ children }) {
  const [user, setUser] = useState(pb.authStore.model);
  const [isInitializing, setIsInitializing] = useState(true);

  useEffect(() => {
    // Connect to PocketBase on mount
    connectPocketBase().catch(console.warn);

    // Listen for auth changes
    const unsubscribe = pb.authStore.onChange((token, model) => {
      setUser(model);
    });
    
    setIsInitializing(false);

    return () => {
      unsubscribe();
    };
  }, []);

  // After a session has ended, this device still holds that account's data and
  // perhaps changes that were never sent. Signing in as someone else would send
  // them to the wrong account, so the sign-in happens on a separate client and
  // is only taken over once it is known to be the same account.
  const signInOn = async (signIn) => {
    const client = new PocketBase(pb.baseUrl, new BaseAuthStore());
    // No awaits before this call: Safari only allows the Google popup when it
    // opens directly from the tap.
    const authData = await signIn(client.collection('users'));
    const previous = pb.authStore.model;
    if (previous && previous.id !== client.authStore.model.id) {
      const err = new Error(
        `This device holds the data of ${previous.email || 'another account'}. Sign in with that account, or use Sign Out in Settings first.`
      );
      err.code = 'DIFFERENT_ACCOUNT';
      throw err;
    }
    localStorage.removeItem('STOCK_GUEST_SESSION');
    pb.authStore.save(client.authStore.token, client.authStore.model);
    return authData;
  };

  const loginWithOAuth = async (providerName) => {
    try {
      return await signInOn((users) => users.authWithOAuth2({ provider: providerName }));
    } catch (err) {
      console.error(`OAuth login failed for ${providerName}:`, err);
      throw err;
    }
  };

  const loginWithPassword = async (email, password) => {
    try {
      return await signInOn((users) => users.authWithPassword(email, password));
    } catch (err) {
      console.error('Password login failed:', err);
      throw err;
    }
  };

  const signup = async (email, password, passwordConfirm) => {
    try {
      await pb.collection('users').create({
        email,
        password,
        passwordConfirm
      });
      // Automatically log in after signup
      return await loginWithPassword(email, password);
    } catch (err) {
      console.error('Signup failed:', err);
      throw err;
    }
  };

  const loginAsGuest = async () => {
    // Clear any previous local data for the guest session
    await localforage.clear();
    // Recorded so the rest of the app can tell "local by choice" apart from
    // "session did not carry over", which look identical otherwise.
    localStorage.setItem('STOCK_GUEST_SESSION', '1');
    setUser({ id: 'guest', email: 'Guest User', isGuest: true });
  };

  // Deletes everything on this device, unsent changes included: callers check
  // for those first (see Settings).
  const logout = async () => {
    pb.authStore.clear();
    localStorage.removeItem('STOCK_GUEST_SESSION');
    setUser(null);
    // Wipe local databases to prevent data leakage between users. The records
    // live in their own localforage instances, which clearing the default one
    // does not touch.
    try {
      await clearAll();
      await localforage.clear();
      forgetSettingsRecord();
      lockSession();
      // Reload the page to reset all states globally
      window.location.href = '/login';
    } catch (err) {
      console.error('Failed to clear local data on logout:', err);
    }
  };

  return (
    <AuthContext.Provider value={{
      user,
      isInitializing,
      loginWithOAuth,
      loginWithPassword,
      signup,
      loginAsGuest,
      logout
    }}>
      {!isInitializing && children}
    </AuthContext.Provider>
  );
}

export const useAuth = () => {
  const context = useContext(AuthContext);
  if (!context) throw new Error("useAuth must be used within AuthProvider");
  return context;
};
