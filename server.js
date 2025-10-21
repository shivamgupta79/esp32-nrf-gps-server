// server.js
const express = require('express');
const http = require('http');
const bodyParser = require('body-parser');
const socketio = require('socket.io');
const cors = require('cors');
const fs = require('fs');
const path = require('path');
const sqlite3 = require('sqlite3').verbose();
const ExcelJS = require('exceljs');

const app = express();
const server = http.createServer(app);
const io = socketio(server, { cors: { origin: "*" }});

app.use(cors());
app.use(bodyParser.json());
app.use(express.static(path.join(__dirname, 'public')));

// Ensure data folder exists
const dataDir = path.join(__dirname, 'data');
if (!fs.existsSync(dataDir)) fs.mkdirSync(dataDir);

// SQLite DB
const dbFile = path.join(dataDir, 'tracker.db');
const db = new sqlite3.Database(dbFile);

db.serialize(() => {
  db.run(`CREATE TABLE IF NOT EXISTS scans (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    tag_uid TEXT NOT NULL,
    device TEXT,
    source TEXT,
    lat REAL,
    lon REAL,
    timestamp TEXT
  )`);
});

// In-memory lastSeen
const lastSeen = {};

// POST /api/scan
app.post('/api/scan', (req, res) => {
  const body = req.body || {};
  if (!body.tag_uid) return res.status(400).json({ ok:false, error:"tag_uid required" });

  const entry = {
    tag_uid: body.tag_uid,
    device: body.device || 'unknown',
    source: body.source || 'unknown',
    lat: typeof body.lat === 'number' ? body.lat : (body.lat ? Number(body.lat) : null),
    lon: typeof body.lon === 'number' ? body.lon : (body.lon ? Number(body.lon) : null),
    timestamp: new Date().toISOString()
  };

  const stmt = db.prepare(`INSERT INTO scans (tag_uid, device, source, lat, lon, timestamp)
                           VALUES (?, ?, ?, ?, ?, ?)`);

  stmt.run(entry.tag_uid, entry.device, entry.source, entry.lat, entry.lon, entry.timestamp, function(err){
    if(err) return res.status(500).json({ ok:false, error:"DB error" });

    lastSeen[entry.tag_uid] = { id: this.lastID, ...entry };

    db.get('SELECT * FROM scans WHERE id=?', [this.lastID], (err2, row)=>{
      if(!err2 && row) io.emit('scan', row);
      res.json({ ok:true, entry: row || entry });
    });
  });

  stmt.finalize();
});

// GET /api/last
app.get('/api/last', (req,res)=>res.json({ ok:true, lastSeen }));

// GET /api/events
app.get('/api/events', (req,res)=>{
  const limit = Math.min(parseInt(req.query.limit||"100"),1000);
  const offset = Math.max(parseInt(req.query.offset||"0"),0);
  db.all(`SELECT * FROM scans ORDER BY id DESC LIMIT ? OFFSET ?`, [limit, offset], (err, rows)=>{
    if(err) return res.status(500).json({ ok:false, error:"DB error" });
    res.json({ ok:true, events: rows });
  });
});

// Export CSV
app.get('/export.csv', (req,res)=>{
  db.all(`SELECT * FROM scans ORDER BY id ASC`, [], (err, rows)=>{
    if(err) return res.status(500).send("DB error");
    res.setHeader('Content-Disposition','attachment; filename="scans.csv"');
    res.setHeader('Content-Type','text/csv');
    res.write('id,tag_uid,device,source,lat,lon,timestamp\n');
    rows.forEach(r=>{
      const line = [
        r.id,
        `"${String(r.tag_uid).replace(/"/g,'""')}"`,
        `"${String(r.device||'').replace(/"/g,'""')}"`,
        `"${String(r.source||'').replace(/"/g,'""')}"`,
        r.lat!==null?r.lat:'',
        r.lon!==null?r.lon:'',
        `"${String(r.timestamp).replace(/"/g,'""')}"`
      ].join(',');
      res.write(line+'\n');
    });
    res.end();
  });
});

// Export Excel
app.get('/export.xlsx', async (req,res)=>{
  db.all(`SELECT * FROM scans ORDER BY id ASC`, [], async (err, rows)=>{
    if(err) return res.status(500).send("DB error");
    const workbook = new ExcelJS.Workbook();
    const sheet = workbook.addWorksheet('Scans');
    sheet.columns = [
      { header:'ID', key:'id', width:8 },
      { header:'Tag UID', key:'tag_uid', width:30 },
      { header:'Device', key:'device', width:20 },
      { header:'Source', key:'source', width:15 },
      { header:'Latitude', key:'lat', width:12 },
      { header:'Longitude', key:'lon', width:12 },
      { header:'Timestamp', key:'timestamp', width:25 }
    ];
    rows.forEach(r=>sheet.addRow(r));
    res.setHeader('Content-Type','application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
    res.setHeader('Content-Disposition','attachment; filename="scans.xlsx"');
    await workbook.xlsx.write(res);
    res.end();
  });
});

// Health check
app.get('/health',(req,res)=>res.json({ ok:true, uptime: process.uptime() }));

// Default root
app.get('/',(req,res)=>res.sendFile(path.join(__dirname,'public','index.html')));

// Socket.io
io.on('connection', socket=>{
  console.log('Dashboard connected:', socket.id);
  socket.emit('initial',{ lastSeen });
});

// Start server
const port = process.env.PORT || 3000;
server.listen(port, ()=>console.log(`Server running on http://localhost:${port}`));
