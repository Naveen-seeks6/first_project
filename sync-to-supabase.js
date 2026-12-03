/**
 * TableBite - Sync SQLite Data to Supabase Cloud
 * Run: node sync-to-supabase.js
 */

const fs = require('node:fs');
const path = require('node:path');

// 1. Load .env
const envPath = path.join(__dirname, '.env');
if (fs.existsSync(envPath)) {
  const envContent = fs.readFileSync(envPath, 'utf8');
  envContent.split('\n').forEach(line => {
    const trimmed = line.trim();
    if (trimmed && !trimmed.startsWith('#') && trimmed.includes('=')) {
      const splitIdx = trimmed.indexOf('=');
      const key = trimmed.slice(0, splitIdx).trim();
      const val = trimmed.slice(splitIdx + 1).trim().replace(/^["']|["']$/g, '');
      if (key && !process.env[key]) process.env[key] = val;
    }
  });
}

const SUPABASE_URL = process.env.SUPABASE_URL || 'https://zkvlkxmyeyfyjmjulqj.supabase.co';
const SUPABASE_KEY = process.env.SUPABASE_SERVICE_ROLE_KEY || process.env.SUPABASE_ANON_KEY;

if (!SUPABASE_KEY) {
  console.error('\n❌ ERROR: SUPABASE_ANON_KEY (or SUPABASE_SERVICE_ROLE_KEY) is missing in .env');
  console.error('Please add your Supabase API key to .env and run this script again.\n');
  process.exit(1);
}

const { db } = require('./db.js');

async function supaPost(endpoint, data) {
  const url = `${SUPABASE_URL.replace(/\/$/, '')}/rest/v1${endpoint}`;
  const res = await fetch(url, {
    method: 'POST',
    headers: {
      'apikey': SUPABASE_KEY,
      'Authorization': `Bearer ${SUPABASE_KEY}`,
      'Content-Type': 'application/json',
      'Prefer': 'resolution=merge-duplicates'
    },
    body: JSON.stringify(data)
  });

  if (!res.ok) {
    const errText = await res.text();
    throw new Error(`Failed to push to ${endpoint}: [${res.status}] ${errText}`);
  }
}

async function runSync() {
  console.log(`\n🚀 Connecting to Supabase: ${SUPABASE_URL}`);

  try {
    // 1. Categories
    const categories = db.prepare('SELECT * FROM categories ORDER BY display_order ASC').all();
    console.log(`- Uploading ${categories.length} categories...`);
    await supaPost('/categories', categories);
    console.log('  ✓ Categories synced.');

    // 2. Products
    const products = db.prepare('SELECT * FROM products').all().map(p => ({
      id: p.id,
      category_id: p.category_id,
      name: p.name,
      description: p.description,
      base_price: p.base_price,
      image_url: p.image_url,
      is_veg: Boolean(p.is_veg),
      is_spicy: Boolean(p.is_spicy),
      is_bestseller: Boolean(p.is_bestseller),
      is_available: Boolean(p.is_available),
      portions: JSON.parse(p.portions || '[]'),
      addons: JSON.parse(p.addons || '[]')
    }));
    console.log(`- Uploading ${products.length} menu items / products...`);
    await supaPost('/products', products);
    console.log('  ✓ Products synced.');

    // 3. Tables
    const tables = db.prepare('SELECT id, table_number, qr_token, capacity, status FROM tables').all();
    console.log(`- Uploading ${tables.length} tables...`);
    await supaPost('/tables', tables);
    console.log('  ✓ Tables synced.');

    // 4. Settings
    const settings = db.prepare('SELECT key, value FROM settings').all();
    console.log(`- Uploading ${settings.length} restaurant settings...`);
    await supaPost('/settings', settings);
    console.log('  ✓ Settings synced.');

    console.log('\n🎉 ALL DATA SYNCED TO SUPABASE SUCCESSFULLY!\n');
  } catch (err) {
    console.error('\n❌ Sync Error:', err.message);
    if (err.cause) {
      console.error('Details:', err.cause.message || err.cause.code || err.cause);
    }
    console.error('\nTroubleshooting Checklist:');
    console.error('1. Check SUPABASE_URL in .env (Check Project Settings -> API in Supabase).');
    console.error('2. Make sure you pasted the anon key (or service_role key) in .env.');
    console.error('3. Run "supabase-schema.sql" in Supabase SQL Editor so the tables exist.\n');
  }
}

runSync();
