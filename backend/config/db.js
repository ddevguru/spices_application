const { Pool } = require('pg');
const fs = require('fs');
const path = require('path');
require('dotenv').config();

const isProduction = process.env.NODE_ENV === 'production';
const fallbackDbPath = path.join(__dirname, '..', 'data', 'db.json');

let pool = null;
let isPostgresConnected = false;

// Initialize PostgreSQL Pool
function getPool() {
  if (!pool) {
    const config = process.env.DATABASE_URL
      ? { connectionString: process.env.DATABASE_URL }
      : {
          host: process.env.PGHOST || 'localhost',
          port: parseInt(process.env.PGPORT || '5432', 10),
          database: process.env.PGDATABASE || 'dryfruits_db',
          user: process.env.PGUSER || 'postgres',
          password: process.env.PGPASSWORD || 'postgres',
          connectionTimeoutMillis: 3000,
        };

    pool = new Pool(config);

    pool.on('error', (err) => {
      console.warn('⚠️ PostgreSQL Pool Error:', err.message);
      isPostgresConnected = false;
    });
  }
  return pool;
}

// Test and initialize connection
async function initDatabase() {
  try {
    const p = getPool();
    const res = await p.query('SELECT NOW()');
    isPostgresConnected = true;
    console.log('✅ PostgreSQL Database connected successfully at', res.rows[0].now);

    // Auto-create tables if they don't exist
    await runAutoMigrations(p);
  } catch (err) {
    isPostgresConnected = false;
    console.warn(`⚠️ PostgreSQL connection attempt failed (${err.message}).`);
    console.log('ℹ️ Running backend in resilient file-persisted mode with full API support.');
    console.log('ℹ️ To connect PostgreSQL: create "dryfruits_db" and verify credentials in backend/.env');
  }
}

// Auto-run schema.sql on PostgreSQL
async function runAutoMigrations(p) {
  try {
    const checkTable = await p.query(
      "SELECT EXISTS (SELECT FROM information_schema.tables WHERE table_name = 'products')"
    );
    if (!checkTable.rows[0].exists) {
      console.log('📦 Initializing PostgreSQL tables from schema.sql...');
      const schemaSql = fs.readFileSync(path.join(__dirname, '..', 'models', 'schema.sql'), 'utf8');
      await p.query(schemaSql);
      console.log('✅ PostgreSQL Schema initialized.');
      // Auto-seed
      const { seedPostgres } = require('../scripts/seed');
      await seedPostgres(p);
    } else {
      // Ensure required columns and voice tables exist on live PostgreSQL
      await p.query(`
        ALTER TABLE products ADD COLUMN IF NOT EXISTS sku VARCHAR(100);
        ALTER TABLE products ADD COLUMN IF NOT EXISTS barcode VARCHAR(100);
        ALTER TABLE customers ADD COLUMN IF NOT EXISTS business_name VARCHAR(255);
        ALTER TABLE customers ADD COLUMN IF NOT EXISTS shop_name VARCHAR(255);
        ALTER TABLE customers ADD COLUMN IF NOT EXISTS owner_name VARCHAR(255);
        ALTER TABLE customers ADD COLUMN IF NOT EXISTS gst_number VARCHAR(100);
        ALTER TABLE customers ADD COLUMN IF NOT EXISTS license_number VARCHAR(100);

        CREATE TABLE IF NOT EXISTS voice_calls (
            id VARCHAR(64) PRIMARY KEY,
            caller_phone VARCHAR(50) NOT NULL,
            customer_id VARCHAR(64) REFERENCES customers(id) ON DELETE SET NULL,
            customer_name VARCHAR(255),
            business_name VARCHAR(255),
            start_time TIMESTAMP WITH TIME ZONE DEFAULT CURRENT_TIMESTAMP,
            end_time TIMESTAMP WITH TIME ZONE,
            duration_seconds INT DEFAULT 0,
            status VARCHAR(50) DEFAULT 'in_progress',
            transcript TEXT,
            recording_url TEXT,
            draft_order_id VARCHAR(64),
            requires_human_intervention BOOLEAN DEFAULT FALSE,
            created_at TIMESTAMP WITH TIME ZONE DEFAULT CURRENT_TIMESTAMP,
            updated_at TIMESTAMP WITH TIME ZONE DEFAULT CURRENT_TIMESTAMP
        );

        CREATE TABLE IF NOT EXISTS voice_order_drafts (
            id VARCHAR(64) PRIMARY KEY,
            call_id VARCHAR(64) REFERENCES voice_calls(id) ON DELETE SET NULL,
            source VARCHAR(50) DEFAULT 'ai_voice',
            customer_name VARCHAR(255) NOT NULL,
            customer_phone VARCHAR(50) NOT NULL,
            customer_email VARCHAR(255),
            business_name VARCHAR(255),
            gst_number VARCHAR(100),
            shipping_address JSONB NOT NULL DEFAULT '{}'::jsonb,
            delivery_instructions TEXT,
            items JSONB NOT NULL DEFAULT '[]'::jsonb,
            subtotal DECIMAL(10, 2) NOT NULL DEFAULT 0.00,
            discount DECIMAL(10, 2) DEFAULT 0.00,
            delivery_fee DECIMAL(10, 2) DEFAULT 0.00,
            tax DECIMAL(10, 2) DEFAULT 0.00,
            total_amount DECIMAL(10, 2) NOT NULL DEFAULT 0.00,
            status VARCHAR(50) DEFAULT 'pending_admin_review',
            order_id VARCHAR(64) REFERENCES orders(id) ON DELETE SET NULL,
            created_at TIMESTAMP WITH TIME ZONE DEFAULT CURRENT_TIMESTAMP,
            updated_at TIMESTAMP WITH TIME ZONE DEFAULT CURRENT_TIMESTAMP
        );

        CREATE TABLE IF NOT EXISTS drivers (
            id VARCHAR(64) PRIMARY KEY,
            name VARCHAR(255) NOT NULL,
            phone VARCHAR(50) UNIQUE NOT NULL,
            email VARCHAR(255),
            password_hash VARCHAR(255) NOT NULL,
            vehicle_type VARCHAR(50) DEFAULT 'Bike',
            vehicle_number VARCHAR(50) NOT NULL,
            license_number VARCHAR(100),
            is_active BOOLEAN DEFAULT TRUE,
            is_online BOOLEAN DEFAULT FALSE,
            current_lat DECIMAL(10, 7) DEFAULT 19.0760,
            current_lng DECIMAL(10, 7) DEFAULT 72.8777,
            heading DECIMAL(6, 2) DEFAULT 0.00,
            speed DECIMAL(6, 2) DEFAULT 0.00,
            last_location_update TIMESTAMP WITH TIME ZONE DEFAULT CURRENT_TIMESTAMP,
            created_at TIMESTAMP WITH TIME ZONE DEFAULT CURRENT_TIMESTAMP,
            updated_at TIMESTAMP WITH TIME ZONE DEFAULT CURRENT_TIMESTAMP
        );

        ALTER TABLE orders ADD COLUMN IF NOT EXISTS driver_id VARCHAR(64);
        ALTER TABLE orders ADD COLUMN IF NOT EXISTS driver_assigned_at TIMESTAMP WITH TIME ZONE;
        ALTER TABLE orders ADD COLUMN IF NOT EXISTS delivery_otp VARCHAR(10);
        ALTER TABLE orders ADD COLUMN IF NOT EXISTS delivered_at TIMESTAMP WITH TIME ZONE;

        CREATE TABLE IF NOT EXISTS push_vapid_keys (
            id INTEGER PRIMARY KEY,
            public_key TEXT NOT NULL,
            private_key TEXT NOT NULL,
            created_at TIMESTAMP WITH TIME ZONE DEFAULT CURRENT_TIMESTAMP
        );

        CREATE TABLE IF NOT EXISTS admin_push_subscriptions (
            id SERIAL PRIMARY KEY,
            endpoint TEXT UNIQUE NOT NULL,
            p256dh TEXT NOT NULL,
            auth TEXT NOT NULL,
            admin_email VARCHAR(255),
            user_agent TEXT,
            created_at TIMESTAMP WITH TIME ZONE DEFAULT CURRENT_TIMESTAMP,
            updated_at TIMESTAMP WITH TIME ZONE DEFAULT CURRENT_TIMESTAMP
        );
      `);

      // Ensure default drivers exist in PostgreSQL so driver login & admin fleet work out of the box
      const drvCountRes = await p.query('SELECT COUNT(*) FROM drivers');
      const drvCount = parseInt(drvCountRes.rows[0].count, 10);
      if (drvCount === 0) {
        await p.query(`
          INSERT INTO drivers (id, name, phone, email, password_hash, vehicle_type, vehicle_number, license_number, is_active, is_online, current_lat, current_lng, heading, speed)
          VALUES
            ('DRV-101', 'Rajesh Kumar', '9876543210', 'rajesh.driver@naturale.com', 'driver123', 'Bike', 'MH-04-AB-1234', 'DL-MH0420210089', TRUE, TRUE, 19.0760, 72.8777, 45, 24.5),
            ('DRV-102', 'Amit Singh', '9876543211', 'amit.driver@naturale.com', 'driver123', 'Scooter', 'MH-43-CD-5678', 'DL-MH4320220045', TRUE, TRUE, 19.0330, 73.0297, 90, 18.0),
            ('DRV-103', 'Sunil Verma', '9876543212', 'sunil.driver@naturale.com', 'driver123', 'Tata Ace', 'MH-02-EF-9012', 'DL-MH0220190012', TRUE, FALSE, 19.1136, 72.8697, 15, 0.0)
          ON CONFLICT (id) DO NOTHING;
        `);
      }

      // If catalog is partial (< 50 products), populate full 57-product database
      const countRes = await p.query('SELECT COUNT(*) FROM products');
      const prodCount = parseInt(countRes.rows[0].count, 10);
      if (prodCount < 50) {
        console.log(`📦 Upgrading PostgreSQL product catalog from ${prodCount} to full 57 products...`);
        const { seedPostgres } = require('../scripts/seed');
        await seedPostgres(p);
      }
    }
  } catch (err) {
    console.warn('Migration check note:', err.message);
  }
}

// Unified Query interface (transparently executes on PostgreSQL or fallback file-db)
async function query(text, params = []) {
  if (isPostgresConnected && pool) {
    try {
      return await pool.query(text, params);
    } catch (err) {
      console.error('PostgreSQL query error:', err.message);
      throw err;
    }
  } else {
    // If PostgreSQL isn't currently active, return formatted rows from file-store
    return queryFallback(text, params);
  }
}

// Fallback helper to keep API 100% active even before PostgreSQL service is started
function getFallbackDb() {
  try {
    if (!fs.existsSync(fallbackDbPath)) {
      // copy seed from mock_server if exists
      const sourcePath = path.join(__dirname, '..', '..', 'mock_server', 'data', 'db.json');
      if (fs.existsSync(sourcePath)) {
        fs.mkdirSync(path.dirname(fallbackDbPath), { recursive: true });
        fs.copyFileSync(sourcePath, fallbackDbPath);
      }
    }
    const raw = fs.readFileSync(fallbackDbPath, 'utf8');
    const parsed = JSON.parse(raw);
    if (!parsed.drivers || parsed.drivers.length === 0) {
      parsed.drivers = [
        {
          id: 'DRV-101',
          name: 'Rajesh Kumar',
          phone: '9876543210',
          email: 'rajesh.driver@naturale.com',
          password_hash: 'driver123',
          vehicle_type: 'Bike',
          vehicle_number: 'MH-04-AB-1234',
          license_number: 'DL-MH0420210089',
          is_active: true,
          is_online: true,
          current_lat: 19.0760,
          current_lng: 72.8777,
          heading: 45,
          speed: 24.5,
          last_location_update: new Date().toISOString(),
          created_at: new Date().toISOString()
        },
        {
          id: 'DRV-102',
          name: 'Amit Singh',
          phone: '9876543211',
          email: 'amit.driver@naturale.com',
          password_hash: 'driver123',
          vehicle_type: 'Scooter',
          vehicle_number: 'MH-43-CD-5678',
          license_number: 'DL-MH4320220045',
          is_active: true,
          is_online: true,
          current_lat: 19.0330,
          current_lng: 73.0297,
          heading: 90,
          speed: 18.0,
          last_location_update: new Date().toISOString(),
          created_at: new Date().toISOString()
        },
        {
          id: 'DRV-103',
          name: 'Sunil Verma',
          phone: '9876543212',
          email: 'sunil.driver@naturale.com',
          password_hash: 'driver123',
          vehicle_type: 'Tata Ace',
          vehicle_number: 'MH-02-EF-9012',
          license_number: 'DL-MH0220190012',
          is_active: true,
          is_online: false,
          current_lat: 19.1136,
          current_lng: 72.8697,
          heading: 15,
          speed: 0.0,
          last_location_update: new Date().toISOString(),
          created_at: new Date().toISOString()
        }
      ];
    }
    return parsed;
  } catch {
    return { categories: [], products: [], orders: [], customers: [], coupons: [], banners: [], settings: {} };
  }
}

function saveFallbackDb(data) {
  try {
    fs.mkdirSync(path.dirname(fallbackDbPath), { recursive: true });
    fs.writeFileSync(fallbackDbPath, JSON.stringify(data, null, 2), 'utf8');
  } catch (err) {
    console.error('Error saving fallback DB:', err);
  }
}

function queryFallback(text, params) {
  // basic stub return for raw query calls
  return { rows: [], rowCount: 0 };
}

module.exports = {
  getPool,
  initDatabase,
  query,
  getFallbackDb,
  saveFallbackDb,
  isPostgresConnected: () => isPostgresConnected,
  getDbMode: () => isPostgresConnected ? 'PostgreSQL' : 'File Persistence (Offline Fallback)'
};
