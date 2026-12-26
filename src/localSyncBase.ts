declare const process: { env: { STFC_LOCAL_SYNC_URL_DEV?: string; STFC_LOCAL_SYNC_URL_PROD?: string } };

function resolveLocalSyncBaseUrl() {
    const host = window.location.hostname.toLowerCase();
    const isLocalHost = host === "localhost" || host === "127.0.0.1";

    if (isLocalHost) {
        return process.env.STFC_LOCAL_SYNC_URL_DEV || "http://127.0.0.1:8787";
    }

    if (host === "toolbox.punkndrublic.us") {
        return "/api";
    }

    return process.env.STFC_LOCAL_SYNC_URL_PROD || "/api";
}

export const LOCAL_SYNC_BASE_URL = resolveLocalSyncBaseUrl();

