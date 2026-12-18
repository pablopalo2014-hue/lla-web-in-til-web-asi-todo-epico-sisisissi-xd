const express = require("express");
const bcrypt = require("bcryptjs");
const cors = require("cors");
const fs = require("fs");
const path = require("path");
const crypto = require("crypto");

const app = express();
const PORT = process.env.PORT || 3000;
const DATA_DIR = process.env.DATA_DIR || __dirname;
const DB_FILE = path.join(DATA_DIR, "database.json");
const OWNER_SETUP_CODE = process.env.OWNER_SETUP_CODE || "45567";

fs.mkdirSync(DATA_DIR, { recursive: true });

const defaultDB = {
    users: [],
    chat: [],
    emojis: ["😀", "😂", "😭", "💀", "🔥", "👍", "❤️"],
    adminEmojis: [],
    market: [],
    missions: [
        { id: 1, text: "Saluda a la comunidad en el chat", reward: 5 },
        { id: 2, text: "Explora el mercado", reward: 5 },
        { id: 3, text: "Encuentra la llave verde", reward: 10 }
    ],
    events: [],
    ideas: [],
    collectedKeys: [],
    usedOwnerCode: false,
    nextItemId: 1
};

function loadDB() {
    try {
        if (!fs.existsSync(DB_FILE)) {
            fs.writeFileSync(DB_FILE, JSON.stringify(defaultDB, null, 2));
            return structuredClone(defaultDB);
        }
        const parsed = JSON.parse(fs.readFileSync(DB_FILE, "utf8"));
        return { ...structuredClone(defaultDB), ...parsed };
    } catch (error) {
        console.error("No se pudo leer database.json:", error);
        throw new Error("No se pudo cargar la base de datos.");
    }
}

let db = loadDB();
const sessions = new Map();

function saveDB() {
    const tempFile = DB_FILE + ".tmp";
    fs.writeFileSync(tempFile, JSON.stringify(db, null, 2));
    fs.renameSync(tempFile, DB_FILE);
}

function publicUser(user) {
    return {
        id: user.id,
        username: user.username,
        role: user.role,
        coins: user.coins,
        inventory: user.inventory || []
    };
}

function getToken(req) {
    const header = req.headers.authorization || "";
    return header.startsWith("Bearer ") ? header.slice(7) : null;
}

function authenticated(req, res, next) {
    const token = getToken(req);
    const session = token ? sessions.get(token) : null;
    if (!session) {
        return res.status(401).json({ success: false, message: "Sesión no válida. Inicia sesión otra vez." });
    }
    const user = db.users.find(u => u.id === session.userId);
    if (!user) {
        sessions.delete(token);
        return res.status(401).json({ success: false, message: "La cuenta ya no existe." });
    }
    req.user = user;
    req.token = token;
    next();
}

function requireRoles(...roles) {
    return (req, res, next) => {
        if (!roles.includes(req.user.role)) {
            return res.status(403).json({ success: false, message: "No tienes permisos para realizar esta acción." });
        }
        next();
    };
}

function cleanString(value, max = 500) {
    return typeof value === "string" ? value.trim().slice(0, max) : "";
}

app.use(cors({
    origin: process.env.FRONTEND_URL
        ? process.env.FRONTEND_URL.split(",").map(x => x.trim())
        : true
}));
app.use(express.json({ limit: "30kb" }));
app.use(express.static(path.join(__dirname, "public")));

app.get("/", (req, res) => res.sendFile(path.join(__dirname, "public", "index.html")));
app.get("/home", (req, res) => res.sendFile(path.join(__dirname, "public", "home.html")));
app.get("/code", (req, res) => res.sendFile(path.join(__dirname, "public", "code.html")));
app.get("/401", (req, res) => res.status(401).sendFile(path.join(__dirname, "public", "401.html"), err => {
    if (err) res.status(401).send("401 - Acceso no autorizado");
}));

app.get("/api/health", (req, res) => {
    res.json({ success: true, message: "La Web Inútil está funcionando correctamente.", server: "La Web Inútil API" });
});

// Crear la cuenta Owner: el código se valida exclusivamente en el servidor y solo se usa una vez.
app.post("/api/register-owner", async (req, res) => {
    try {
        const code = cleanString(req.body.code, 100);
        const username = cleanString(req.body.username, 24);
        const password = typeof req.body.password === "string" ? req.body.password : "";

        if (db.usedOwnerCode || db.users.some(u => u.role === "owner")) {
            return res.status(409).json({ success: false, message: "La cuenta Owner ya ha sido inicializada." });
        }
        if (!OWNER_SETUP_CODE || code !== OWNER_SETUP_CODE) {
            return res.status(403).json({ success: false, message: "Código inválido." });
        }
        if (username.length < 3 || password.length < 8 || password.length > 128) {
            return res.status(400).json({ success: false, message: "El usuario debe tener al menos 3 caracteres y la contraseña entre 8 y 128." });
        }
        if (db.users.some(u => u.username.toLowerCase() === username.toLowerCase())) {
            return res.status(409).json({ success: false, message: "Ese nombre de usuario ya existe." });
        }

        const user = {
            id: crypto.randomUUID(),
            username,
            password: await bcrypt.hash(password, 12),
            role: "owner",
            coins: 0,
            inventory: [],
            createdAt: new Date().toISOString()
        };
        db.users.push(user);
        db.usedOwnerCode = true;
        saveDB();

        res.status(201).json({ success: true, message: "Cuenta Owner creada correctamente." });
    } catch (error) {
        console.error("Error creando Owner:", error);
        res.status(500).json({ success: false, message: "Error interno del servidor." });
    }
});

// Inicio de sesión
app.post("/api/login", async (req, res) => {
    try {
        const username = cleanString(req.body.username, 24);
        const password = typeof req.body.password === "string" ? req.body.password : "";
        const user = db.users.find(u => u.username.toLowerCase() === username.toLowerCase());

        if (!user || !(await bcrypt.compare(password, user.password))) {
            return res.status(401).json({ success: false, message: "Usuario o contraseña incorrectos." });
        }

        const token = crypto.randomBytes(32).toString("hex");
        sessions.set(token, { userId: user.id, createdAt: Date.now() });

        res.json({ success: true, user: publicUser(user), token });
    } catch (error) {
        console.error("Error en login:", error);
        res.status(500).json({ success: false, message: "Error interno del servidor." });
    }
});

app.post("/api/logout", authenticated, (req, res) => {
    sessions.delete(req.token);
    res.json({ success: true });
});

app.get("/api/me", authenticated, (req, res) => {
    res.json({ success: true, user: publicUser(req.user) });
});

// Estado de la web
app.get("/api/state", authenticated, (req, res) => {
    res.json({
        success: true,
        chat: db.chat.slice(-200),
        emojis: db.emojis,
        adminEmojis: db.adminEmojis,
        market: db.market,
        missions: db.missions,
        events: db.events,
        profiles: db.users.map(publicUser),
        ideas: db.ideas
    });
});

// Chat
app.post("/api/chat", authenticated, (req, res) => {
    const text = cleanString(req.body.text, 500);
    if (!text) return res.status(400).json({ success: false, message: "El mensaje está vacío." });

    db.chat.push({
        id: crypto.randomUUID(),
        username: req.user.username,
        text,
        time: new Date().toLocaleTimeString("es-ES", { hour: "2-digit", minute: "2-digit" })
    });
    if (db.chat.length > 500) db.chat = db.chat.slice(-500);
    saveDB();
    res.json({ success: true });
});

// Comprar artículos
app.post("/api/market/buy", authenticated, (req, res) => {
    const item = db.market.find(i => i.id === Number(req.body.itemId));
    if (!item) return res.status(404).json({ success: false, message: "El artículo no existe." });
    if (req.user.inventory.some(i => i.id === item.id)) {
        return res.status(409).json({ success: false, message: "Ya tienes este artículo." });
    }
    if (req.user.coins < item.price) {
        return res.status(400).json({ success: false, message: "No tienes suficientes Inútil Coins." });
    }

    req.user.coins -= item.price;
    req.user.inventory.push({ id: item.id, name: item.name, desc: item.desc, type: item.type });
    saveDB();
    res.json({ success: true, user: publicUser(req.user) });
});

// Banquero: modificar saldo
app.post("/api/banquero/money", authenticated, requireRoles("owner", "admin", "banquero"), (req, res) => {
    const targetName = cleanString(req.body.username, 24);
    const amount = Number(req.body.amount);
    const target = db.users.find(u => u.username.toLowerCase() === targetName.toLowerCase());

    if (!target || !Number.isSafeInteger(amount) || amount === 0 || Math.abs(amount) > 1000000) {
        return res.status(400).json({ success: false, message: "Usuario o cantidad no válidos." });
    }
    if (target.coins + amount < 0) {
        return res.status(400).json({ success: false, message: "El saldo no puede quedar por debajo de cero." });
    }
    target.coins += amount;
    saveDB();
    res.json({ success: true, user: publicUser(target) });
});

// Vendedor: publicar artículo
app.post("/api/market/item", authenticated, requireRoles("owner", "admin", "vendedor"), (req, res) => {
    const name = cleanString(req.body.name, 60);
    const desc = cleanString(req.body.desc, 250);
    const price = Number(req.body.price);
    const type = cleanString(req.body.type, 30);

    if (!name || !desc || !Number.isSafeInteger(price) || price < 0 || price > 1000000 ||
        !["cosmeticos", "roles", "extras"].includes(type)) {
        return res.status(400).json({ success: false, message: "Datos del artículo no válidos." });
    }

    const item = { id: db.nextItemId++, name, desc, price, type, createdBy: req.user.username };
    db.market.push(item);
    saveDB();
    res.status(201).json({ success: true, item }); 
});

// Administración: crear usuarios y asignar roles permitidos
app.post("/api/admin/users", authenticated, requireRoles("owner", "admin"), async (req, res) => {
    try {
        const username = cleanString(req.body.username, 24);
        const password = typeof req.body.password === "string" ? req.body.password : "";
        const role = cleanString(req.body.role, 20);

        if (username.length < 3 || password.length < 8 || password.length > 128 ||
            !["miembro", "banquero", "vendedor", "admin"].includes(role)) {
            return res.status(400).json({ success: false, message: "Datos de cuenta no válidos." });
        }
        if (db.users.some(u => u.username.toLowerCase() === username.toLowerCase())) {
            return res.status(409).json({ success: false, message: "Ese usuario ya existe." });
        }

        db.users.push({
            id: crypto.randomUUID(),
            username,
            password: await bcrypt.hash(password, 12),
            role,
            coins: 0,
            inventory: [],
            createdAt: new Date().toISOString()
        });
        saveDB();
        res.status(201).json({ success: true, message: "Cuenta creada." });
    } catch (error) {
        console.error("Error creando cuenta:", error);
        res.status(500).json({ success: false, message: "Error interno del servidor." });
    }
});

// Administración: añadir emoji
app.post("/api/admin/emojis", authenticated, requireRoles("owner", "admin"), (req, res) => {
    const emojiTag = cleanString(req.body.emojiTag, 30);
    if (!emojiTag || db.adminEmojis.includes(emojiTag)) {
        return res.status(400).json({ success: false, message: "Emoji vacío o ya existente." });
    }
    db.adminEmojis.push(emojiTag);
    saveDB();
    res.json({ success: true });
});

// Buzón de ideas
app.post("/api/ideas", authenticated, (req, res) => {
    const idea = cleanString(req.body.idea, 1000);
    if (!idea) return res.status(400).json({ success: false, message: "La idea está vacía." });
    db.ideas.push({ id: crypto.randomUUID(), username: req.user.username, idea, createdAt: new Date().toISOString() });
    saveDB();
    res.json({ success: true });
});

// Llave oculta
app.post("/api/keys/collect-key2", authenticated, (req, res) => {
    if (!db.collectedKeys.some(k => k.username === req.user.username && k.key === "key2")) {
        db.collectedKeys.push({ username: req.user.username, key: "key2" });
        saveDB();
    }
    res.json({ success: true });
});

// Cerraduras de la cárcel (estado de demostración)
app.post("/api/jail/unlock", authenticated, (req, res) => {
    const lockNum = Number(req.body.lockNum);
    if (![1, 2, 3].includes(lockNum)) {
        return res.status(400).json({ success: false, message: "Cerradura no válida." });
    }
    if (lockNum === 1) {
        return res.json({ success: true, message: "La cerradura 1 se ha abierto. ¡Buen trabajo!" });
    }
    if (lockNum === 2) {
        const hasKey = db.collectedKeys.some(k => k.username === req.user.username && k.key === "key2");
        return res.json({ success: hasKey, message: hasKey ? "¡La llave verde ha abierto la cerradura 2!" : "Necesitas encontrar la llave verde primero." });
    }
    return res.json({ success: false, message: "La cerradura 3 estará disponible en una futura versión." });
});

// Endpoint no encontrado
app.use("/api", (req, res) => res.status(404).json({ success: false, message: "Endpoint no encontrado." }));

app.listen(PORT, "0.0.0.0", () => {
    console.log("====================================");
    console.log("       LA WEB INÚTIL SERVER");
    console.log("====================================");
    console.log(`Servidor iniciado en el puerto ${PORT}`);
});
