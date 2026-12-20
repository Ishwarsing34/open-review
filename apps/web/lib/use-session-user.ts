'use client';

import { useSyncExternalStore } from 'react';
import { authClient } from '@/lib/auth-client';

const subscribe = () => () => {};

/**
 * The signed-in user, but only after hydration. The server renders without a session, so
 * reading the client's cached session during hydration produces a mismatch; this renders the
 * same empty state first and fills the user in on the next render.
 */
export function useSessionUser() {
    const { data } = authClient.useSession();
    const hydrated = useSyncExternalStore(
        subscribe,
        () => true,
        () => false,
    );
    return hydrated ? data?.user : undefined;
}
