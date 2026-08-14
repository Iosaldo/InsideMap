"use client";

import { useEffect, useState } from "react";

/**
 * Reports connectivity for the offline banner.
 *
 * Starts optimistic (`true`) rather than reading `navigator.onLine` during
 * render: the server has no such API, and a mismatch would flash an offline
 * banner on every first paint.
 */
export function useOnlineStatus() {
  const [online, setOnline] = useState(true);

  useEffect(() => {
    setOnline(navigator.onLine);

    const handleOnline = () => setOnline(true);
    const handleOffline = () => setOnline(false);

    window.addEventListener("online", handleOnline);
    window.addEventListener("offline", handleOffline);
    return () => {
      window.removeEventListener("online", handleOnline);
      window.removeEventListener("offline", handleOffline);
    };
  }, []);

  return online;
}
