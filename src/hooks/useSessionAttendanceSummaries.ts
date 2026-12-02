import { useEffect, useState } from "react";

import { subscribeSessionAttendances } from "../services/sessionService";

export interface SessionAttendanceSummary {
  hadir: number;
  izin: number;
  total: number;
}

export function useSessionAttendanceSummaries(
  sessionIds: string[],
): Record<string, SessionAttendanceSummary> {
  const idsKey = sessionIds.join("|");
  const [summaries, setSummaries] = useState<
    Record<string, SessionAttendanceSummary>
  >({});

  useEffect(() => {
    const ids = idsKey ? idsKey.split("|") : [];

    if (ids.length === 0) return;

    const unsubscribers = ids.map((sessionId) =>
      subscribeSessionAttendances(
        sessionId,
        (items) => {
          const izin = items.filter(
            (item) => item.attendanceStatus === "izin",
          ).length;
          setSummaries((prev) => ({
            ...prev,
            [sessionId]: {
              hadir: items.length - izin,
              izin,
              total: items.length,
            },
          }));
        },
        () => undefined,
      ),
    );

    return () => {
      unsubscribers.forEach((unsubscribe) => unsubscribe());
    };
  }, [idsKey]);

  return summaries;
}
