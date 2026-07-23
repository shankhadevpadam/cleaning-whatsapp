import dotenv from "dotenv";
import express from "express";
import qrcodeTerminal from "qrcode-terminal";
import pino from "pino";

dotenv.config();

const PORT = process.env.PORT || 3300;
const API_TOKEN = process.env.API_TOKEN;
// Vercel's filesystem is read-only outside /tmp; fall back there when running on Vercel.
const AUTH_DIR =
    process.env.AUTH_DIR ||
    (process.env.VERCEL ? "/tmp/auth_info" : "./auth_info");

if (!API_TOKEN) {
    console.warn(
        "WARNING: API_TOKEN is not set. Every endpoint on this service is unauthenticated. Set it in .env before exposing this beyond localhost.",
    );
}

let sock = null;
let connectionStatus = "starting";

async function startSocket() {
    // @whiskeysockets/baileys is ESM-only ("type": "module"); require()-ing it
    // crashes on runtimes without Node's newer require(esm) support (e.g.
    // Vercel's serverless functions), so it must be loaded via dynamic import().
    const {
        default: makeWASocket,
        useMultiFileAuthState,
        fetchLatestBaileysVersion,
        DisconnectReason,
    } = await import("@whiskeysockets/baileys");

    const { state, saveCreds } = await useMultiFileAuthState(AUTH_DIR);
    const { version } = await fetchLatestBaileysVersion();

    sock = makeWASocket({
        version,
        auth: state,
        logger: pino({ level: "silent" }),
        printQRInTerminal: false,
    });

    sock.ev.on("creds.update", saveCreds);

    sock.ev.on("connection.update", (update) => {
        const { connection, lastDisconnect, qr } = update;

        if (qr) {
            connectionStatus = "awaiting_qr_scan";
            console.log(
                "\nScan this QR code from WhatsApp > Linked Devices > Link a Device:\n",
            );
            qrcodeTerminal.generate(qr, { small: true });
        }

        if (connection === "open") {
            connectionStatus = "connected";
            console.log("WhatsApp connected.");
        }

        if (connection === "close") {
            connectionStatus = "disconnected";

            const statusCode = lastDisconnect?.error?.output?.statusCode;
            const loggedOut = statusCode === DisconnectReason.loggedOut;

            console.log("WhatsApp connection closed.", {
                statusCode,
                loggedOut,
            });

            if (loggedOut) {
                console.log(
                    `Session logged out. Delete "${AUTH_DIR}" and restart this service to re-link a number.`,
                );
            } else {
                console.log("Reconnecting...");
                startSocket();
            }
        }
    });
}

startSocket().catch((err) => {
    console.error("Failed to start WhatsApp socket", err);
    process.exit(1);
});

const app = express();
app.use(express.json({ limit: "20mb" }));

function requireAuth(req, res, next) {
    if (!API_TOKEN) {
        return next();
    }

    const header = req.get("authorization") || "";
    const token = header.replace(/^Bearer\s+/i, "");

    if (token !== API_TOKEN) {
        return res.status(401).json({ error: "Unauthorized" });
    }

    next();
}

function requireConnected(req, res, next) {
    if (connectionStatus !== "connected") {
        return res.status(503).json({
            error: `WhatsApp is not connected (status: ${connectionStatus})`,
        });
    }

    next();
}

app.get("/status", requireAuth, (req, res) => {
    res.json({ status: connectionStatus });
});

// Lists groups the linked number has joined, so you can find the target group's id (looks like "xxxxxxxxx@g.us").
app.get("/groups", requireAuth, requireConnected, async (req, res) => {
    try {
        const groups = await sock.groupFetchAllParticipating();
        const list = Object.values(groups).map((group) => ({
            id: group.id,
            name: group.subject,
        }));

        res.json({ groups: list });
    } catch (err) {
        console.error("Failed to fetch groups", err);
        res.status(500).json({ error: err.message });
    }
});

app.post("/send-message", requireAuth, requireConnected, async (req, res) => {
    const { groupId, message } = req.body || {};

    if (!groupId || !message) {
        return res
            .status(422)
            .json({ error: "groupId and message are required" });
    }

    try {
        await sock.sendMessage(groupId, { text: message });
        res.json({ ok: true });
    } catch (err) {
        console.error("Failed to send message", err);
        res.status(500).json({ error: err.message });
    }
});

// body: { groupId: string, caption?: string, images: Array<string | { url: string, caption?: string }> }
app.post("/send-images", requireAuth, requireConnected, async (req, res) => {
    const { groupId, images, caption } = req.body || {};

    if (!groupId || !Array.isArray(images) || images.length === 0) {
        return res.status(422).json({
            error: "groupId and a non-empty images array are required",
        });
    }

    const results = [];

    for (const image of images) {
        const url = typeof image === "string" ? image : image?.url;
        const imageCaption =
            (typeof image === "object" && image?.caption) ||
            caption ||
            undefined;

        if (!url) {
            results.push({ url: null, ok: false, error: "Missing url" });
            continue;
        }

        try {
            await sock.sendMessage(groupId, {
                image: { url },
                caption: "",
            });
            results.push({ url, ok: true });
        } catch (err) {
            console.error("Failed to send image", { url, error: err.message });
            results.push({ url, ok: false, error: err.message });
        }
    }

    const anyFailed = results.some((result) => !result.ok);
    res.status(anyFailed ? 207 : 200).json({ results });
});

app.listen(PORT, () => {
    console.log(`WhatsApp service listening on port ${PORT}`);
});
