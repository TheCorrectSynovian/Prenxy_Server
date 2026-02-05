const express = require('express');
const http = require('http');
const { Server } = require('socket.io');
const path = require('path');
const os = require('os');
const bcrypt = require('bcryptjs');
const Database = require('better-sqlite3');

const app = express();
const server = http.createServer(app);
const io = new Server(server);

app.use(express.static(path.join(__dirname, '.')));
app.use(express.json());

// --- SQLite DATABASE ---
const DB_PATH = path.join(__dirname, 'prenxy.db');
const db = new Database(DB_PATH);
const SALT_ROUNDS = 10;

// Enable WAL mode for better concurrent performance
db.pragma('journal_mode = WAL');

console.log(`🗄️  SQLite database: ${DB_PATH}`);

// --- INITIALIZE TABLES ---
db.exec(`
    CREATE TABLE IF NOT EXISTS users (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        username TEXT UNIQUE NOT NULL,
        password TEXT NOT NULL,
        role TEXT NOT NULL CHECK (role IN ('customer', 'partner')),
        created_at TEXT DEFAULT CURRENT_TIMESTAMP
    );
    
    CREATE TABLE IF NOT EXISTS services (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        name TEXT NOT NULL,
        type TEXT NOT NULL,
        phone TEXT,
        location TEXT,
        lat REAL,
        lng REAL,
        img TEXT,
        owner_id INTEGER NOT NULL,
        status TEXT DEFAULT 'offline',
        created_at TEXT DEFAULT CURRENT_TIMESTAMP,
        FOREIGN KEY (owner_id) REFERENCES users(id)
    );
    
    CREATE TABLE IF NOT EXISTS bookings (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        service_id INTEGER NOT NULL,
        customer_name TEXT NOT NULL,
        customer_location TEXT,
        status TEXT DEFAULT 'pending',
        created_at TEXT DEFAULT CURRENT_TIMESTAMP,
        responded_at TEXT,
        FOREIGN KEY (service_id) REFERENCES services(id)
    );
    
    CREATE INDEX IF NOT EXISTS idx_users_username ON users(username);
    CREATE INDEX IF NOT EXISTS idx_services_type ON services(type);
    CREATE INDEX IF NOT EXISTS idx_bookings_status ON bookings(status);
`);

// --- SEED DEFAULT DATA ---
async function seedDefaults() {
    const userCount = db.prepare('SELECT COUNT(*) as count FROM users').get().count;
    
    if (userCount === 0) {
        console.log('🌱 Seeding default users...');
        const hashedPassword = await bcrypt.hash('password', SALT_ROUNDS);
        
        const insertUser = db.prepare('INSERT INTO users (username, password, role) VALUES (?, ?, ?)');
        insertUser.run('demo-customer', hashedPassword, 'customer');
        insertUser.run('demo-partner', hashedPassword, 'partner');
        
        // Seed default services
        const insertService = db.prepare('INSERT INTO services (name, type, phone, location, lat, lng, img, owner_id, status) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)');
        insertService.run('Urban Barber', 'Barber', '555-0101', 'Downtown', 40.758, -73.9855, 'https://picsum.photos/seed/barber/400/400', 2, 'online');
        insertService.run('Shine Car Wash', 'Cleaner', '555-0102', 'Uptown', 40.7769, -73.9813, 'https://picsum.photos/seed/carwash/400/400', 2, 'online');
        
        console.log('✅ Default data seeded');
    }
}

// 5 Predefined Services (brand-locked)
const allowedServices = [
    { name: 'Urban Barber', type: 'Barber' },
    { name: 'Shine Car Wash', type: 'Cleaner' },
    { name: 'Chef@Home', type: 'Cook' },
    { name: 'Maid On Call', type: 'Maid' },
    { name: 'Speed Courier', type: 'Delivery' }
];

// Map serviceId to socketId for real-time ringing
const providerSockets = new Map();
const userSockets = new Map();

// --- PREPARED STATEMENTS (for performance) ---
const stmt = {
    getUserByUsername: db.prepare('SELECT * FROM users WHERE username = ?'),
    getUserById: db.prepare('SELECT * FROM users WHERE id = ?'),
    insertUser: db.prepare('INSERT INTO users (username, password, role) VALUES (?, ?, ?)'),
    getAllUsers: db.prepare('SELECT id, username, role, created_at FROM users'),
    
    getAllServices: db.prepare('SELECT * FROM services'),
    getServiceById: db.prepare('SELECT * FROM services WHERE id = ?'),
    insertService: db.prepare('INSERT INTO services (name, type, phone, location, lat, lng, img, owner_id, status) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)'),
    updateServiceStatus: db.prepare('UPDATE services SET status = ? WHERE id = ?'),
    
    getAllBookings: db.prepare('SELECT * FROM bookings ORDER BY created_at DESC'),
    insertBooking: db.prepare('INSERT INTO bookings (service_id, customer_name, customer_location, status) VALUES (?, ?, ?, ?)'),
    updateBookingStatus: db.prepare('UPDATE bookings SET status = ?, responded_at = ? WHERE id = ?'),
    
    getStats: db.prepare(`
        SELECT 
            (SELECT COUNT(*) FROM users) as total_users,
            (SELECT COUNT(*) FROM services) as total_services,
            (SELECT COUNT(*) FROM bookings) as total_bookings,
            (SELECT COUNT(*) FROM users WHERE role = 'customer') as customers,
            (SELECT COUNT(*) FROM users WHERE role = 'partner') as partners
    `)
};

// --- API ROUTES ---

// Auth: Register (with password hashing)
app.post('/api/auth/register', async (req, res) => {
    const { username, password, role } = req.body;
    if (!username || !password || !role) {
        return res.status(400).json({ error: 'Missing fields' });
    }
    if (password.length < 4) {
        return res.status(400).json({ error: 'Password must be at least 4 characters' });
    }
    if (!['customer', 'partner'].includes(role)) {
        return res.status(400).json({ error: 'Invalid role' });
    }
    
    const exists = stmt.getUserByUsername.get(username);
    if (exists) return res.status(409).json({ error: 'User already exists' });

    try {
        const hashedPassword = await bcrypt.hash(password, SALT_ROUNDS);
        const result = stmt.insertUser.run(username, hashedPassword, role);
        
        console.log(`👤 New user registered: ${username} (${role})`);
        return res.json({ 
            success: true, 
            user: { id: result.lastInsertRowid, username, role } 
        });
    } catch (err) {
        console.error('❌ Registration error:', err.message);
        return res.status(500).json({ error: 'Registration failed' });
    }
});

// Auth: Login (with password verification)
app.post('/api/auth/login', async (req, res) => {
    const { username, password } = req.body;
    if (!username || !password) {
        return res.status(400).json({ error: 'Missing username or password' });
    }
    
    const user = stmt.getUserByUsername.get(username);
    if (!user) return res.status(401).json({ error: 'Invalid credentials' });
    
    try {
        const isValid = await bcrypt.compare(password, user.password);
        if (!isValid) return res.status(401).json({ error: 'Invalid credentials' });
        
        console.log(`🔐 User logged in: ${username}`);
        return res.json({ 
            success: true, 
            user: { 
                id: user.id, 
                username: user.username, 
                role: user.role,
                token: `token_${user.id}_${Date.now()}`
            } 
        });
    } catch (err) {
        console.error('❌ Login error:', err.message);
        return res.status(500).json({ error: 'Login failed' });
    }
});

// Get all services
app.get('/api/services', (req, res) => {
    const services = stmt.getAllServices.all();
    // Transform to match expected format
    const formatted = services.map(s => ({
        id: s.id,
        name: s.name,
        type: s.type,
        phone: s.phone,
        loc: s.location,
        lat: s.lat,
        lng: s.lng,
        img: s.img,
        ownerId: s.owner_id,
        status: s.status,
        createdAt: s.created_at
    }));
    res.json(formatted);
});

// Get all users (admin endpoint - NO PASSWORDS!)
app.get('/api/users', (req, res) => {
    const users = stmt.getAllUsers.all();
    res.json(users);
});

// Get all bookings
app.get('/api/bookings', (req, res) => {
    const bookings = stmt.getAllBookings.all();
    res.json(bookings);
});

// Get stats
app.get('/api/stats', (req, res) => {
    const stats = stmt.getStats.get();
    stats.onlineProviders = providerSockets.size;
    res.json(stats);
});

// Register a new service (Partner App)
app.post('/api/register', (req, res) => {
    const { name, type, phone, loc, lat, lng, ownerId } = req.body;
    
    if (!name || !type || !phone || !ownerId) {
        return res.status(400).json({ error: 'Missing fields' });
    }

    const allowed = allowedServices.find(s => s.name === name && s.type === type);
    if (!allowed) {
        return res.status(403).json({ error: 'Service not allowed. Use predefined options.' });
    }

    const owner = stmt.getUserById.get(ownerId);
    if (!owner || owner.role !== 'partner') {
        return res.status(403).json({ error: 'Only partners can register services' });
    }

    try {
        const img = `https://picsum.photos/seed/${type.toLowerCase()}-${Date.now()}/400/400`;
        const result = stmt.insertService.run(name, type, phone, loc || 'Unknown', lat || null, lng || null, img, owner.id, 'online');
        
        const newService = {
            id: result.lastInsertRowid,
            name, type, phone,
            loc: loc || 'Unknown',
            lat, lng, img,
            ownerId: owner.id,
            status: 'online'
        };

        console.log(`🛠️  [NEW SERVICE] ${name} (${type}) registered by user ${owner.id}`);
        
        // Broadcast updated services
        const allServices = stmt.getAllServices.all().map(s => ({
            id: s.id, name: s.name, type: s.type, phone: s.phone,
            loc: s.location, lat: s.lat, lng: s.lng, img: s.img,
            ownerId: s.owner_id, status: s.status
        }));
        io.emit('services_updated', allServices);
        
        res.json({ success: true, service: newService });
    } catch (err) {
        console.error('❌ Service registration error:', err.message);
        res.status(500).json({ error: 'Failed to register service' });
    }
});

// --- SOCKET.IO LOGIC ---
io.on('connection', (socket) => {
    console.log('🔌 User connected:', socket.id);

    socket.on('whoami', (userId) => {
        if (userId) userSockets.set(userId, socket.id);
    });

    socket.on('partner_login', (serviceId) => {
        console.log(`🟢 Partner online: Service ID ${serviceId}`);
        providerSockets.set(parseInt(serviceId), socket.id);
        
        // Update service status in database
        stmt.updateServiceStatus.run('online', parseInt(serviceId));
        
        // Broadcast updated services
        const allServices = stmt.getAllServices.all().map(s => ({
            id: s.id, name: s.name, type: s.type, phone: s.phone,
            loc: s.location, lat: s.lat, lng: s.lng, img: s.img,
            ownerId: s.owner_id, status: s.status
        }));
        io.emit('services_updated', allServices);
    });

    socket.on('book_service', (data) => {
        const { serviceId, customerName, location } = data;
        console.log(`📲 Booking request from ${customerName} for Service ID ${serviceId}`);

        // Save booking to database
        const result = stmt.insertBooking.run(parseInt(serviceId), customerName, location, 'pending');
        const bookingId = result.lastInsertRowid;

        const providerSocketId = providerSockets.get(parseInt(serviceId));
        
        if (providerSocketId) {
            io.to(providerSocketId).emit('ring', {
                bookingId,
                customerName,
                location,
                message: `New Booking from ${customerName}!`
            });
            socket.emit('booking_status', { success: true, message: "Request sent to provider! Waiting for response..." });
            console.log(`🔔 Ringing provider ${serviceId}`);
        } else {
            stmt.updateBookingStatus.run('provider_offline', new Date().toISOString(), bookingId);
            socket.emit('booking_status', { success: false, message: "Provider is currently offline." });
        }
    });

    socket.on('booking_response', (data) => {
        const { bookingId, accepted } = data;
        const status = accepted ? 'accepted' : 'declined';
        stmt.updateBookingStatus.run(status, new Date().toISOString(), bookingId);
        console.log(`📋 Booking ${bookingId} ${status}`);
    });

    socket.on('disconnect', () => {
        for (const [id, sockId] of providerSockets.entries()) {
            if (sockId === socket.id) {
                providerSockets.delete(id);
                stmt.updateServiceStatus.run('offline', id);
                
                // Broadcast updated services
                const allServices = stmt.getAllServices.all().map(s => ({
                    id: s.id, name: s.name, type: s.type, phone: s.phone,
                    loc: s.location, lat: s.lat, lng: s.lng, img: s.img,
                    ownerId: s.owner_id, status: s.status
                }));
                io.emit('services_updated', allServices);
                
                console.log(`🔴 Provider ${id} went offline`);
                break;
            }
        }
        for (const [uid, sockId] of userSockets.entries()) {
            if (sockId === socket.id) {
                userSockets.delete(uid);
                break;
            }
        }
    });
});

// --- START SERVER ---
const PORT = 8000;

async function start() {
    await seedDefaults();
    
    const stats = stmt.getStats.get();
    console.log(`📊 Database: ${stats.total_users} users, ${stats.total_services} services, ${stats.total_bookings} bookings`);
    
    server.listen(PORT, '0.0.0.0', () => {
        console.log(`\n🚀 Server running on port ${PORT}`);
        
        const interfaces = os.networkInterfaces();
        console.log("\n--- CONNECT YOUR PHONE HERE: ---");
        console.log(`http://localhost:${PORT}`);
        for (const name of Object.keys(interfaces)) {
            for (const iface of interfaces[name]) {
                if (iface.family === 'IPv4' && !iface.internal) {
                    console.log(`http://${iface.address}:${PORT}`);
                }
            }
        }
        console.log("--------------------------------\n");
        console.log("📡 API Endpoints:");
        console.log("   POST /api/auth/register - Register new user");
        console.log("   POST /api/auth/login    - Login");
        console.log("   GET  /api/services      - List all services");
        console.log("   GET  /api/users         - List all users");
        console.log("   GET  /api/bookings      - List all bookings");
        console.log("   GET  /api/stats         - Server statistics");
        console.log("   POST /api/register      - Register new service\n");
    });
}

// Graceful shutdown
process.on('SIGINT', () => {
    console.log('\n💾 Closing database...');
    db.close();
    console.log('✅ Database closed. Goodbye!');
    process.exit(0);
});

start();
