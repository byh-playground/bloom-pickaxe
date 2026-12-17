const resumeStorageKey = 'bloom-pickaxe:resume';
export function readResume() {
    try {
        const parsed = JSON.parse(sessionStorage.getItem(resumeStorageKey) ?? 'null');
        if (
            parsed &&
            typeof parsed.channel === 'string' &&
            parsed.channel &&
            typeof parsed.ticket === 'string' &&
            parsed.ticket
        )
            return { channel: parsed.channel, ticket: parsed.ticket };
    } catch {
        // Corrupt or unavailable storage simply means a fresh join.
    }
    return null;
}

export function writeResume(resume) {
    try {
        if (resume) sessionStorage.setItem(resumeStorageKey, JSON.stringify(resume));
        else sessionStorage.removeItem(resumeStorageKey);
    } catch {
        // Resume is best-effort; the seat grace still covers in-page retries.
    }
}
