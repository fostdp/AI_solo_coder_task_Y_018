const express = require('express');
const sqlite3 = require('sqlite3').verbose();
const cors = require('cors');
const path = require('path');
const fs = require('fs');

const app = express();
const PORT = 3000;

app.use(cors());
app.use(express.json({ limit: '10mb' }));
app.use(express.static('public'));

const DB_PATH = './coastal_erosion.db';
const db = new sqlite3.Database(DB_PATH);

db.serialize(() => {
  db.run(`CREATE TABLE IF NOT EXISTS configurations (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    wave_height REAL,
    wave_period REAL,
    sediment_size REAL,
    created_at DATETIME DEFAULT CURRENT_TIMESTAMP
  )`);

  db.run(`CREATE INDEX IF NOT EXISTS idx_config_created_at 
          ON configurations(created_at)`);

  db.run(`CREATE TABLE IF NOT EXISTS snapshots (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    config_id INTEGER,
    time_step INTEGER,
    simulation_time REAL,
    shoreline_position TEXT,
    erosion_rate REAL,
    total_erosion REAL,
    created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
    FOREIGN KEY (config_id) REFERENCES configurations(id)
  )`);

  db.run(`CREATE INDEX IF NOT EXISTS idx_snapshots_config_id 
          ON snapshots(config_id)`);
  db.run(`CREATE INDEX IF NOT EXISTS idx_snapshots_simulation_time 
          ON snapshots(simulation_time)`);
  db.run(`CREATE INDEX IF NOT EXISTS idx_snapshots_created_at 
          ON snapshots(created_at)`);
  db.run(`CREATE INDEX IF NOT EXISTS idx_snapshots_config_time 
          ON snapshots(config_id, simulation_time)`);

  console.log('✅ 数据库表和索引初始化完成');
});

app.get('/', (req, res) => {
  res.sendFile(path.join(__dirname, 'public', 'index.html'));
});

app.get('/api/health', (req, res) => {
  res.json({ status: 'ok', timestamp: new Date().toISOString() });
});

app.post('/api/config', (req, res) => {
  const { wave_height, wave_period, sediment_size } = req.body;
  
  if (wave_height == null || wave_period == null || sediment_size == null) {
    return res.status(400).json({ error: '缺少必要参数' });
  }

  db.run(
    'INSERT INTO configurations (wave_height, wave_period, sediment_size) VALUES (?, ?, ?)',
    [wave_height, wave_period, sediment_size],
    function(err) {
      if (err) {
        res.status(500).json({ error: err.message });
        return;
      }
      res.json({ 
        id: this.lastID, 
        wave_height, 
        wave_period, 
        sediment_size,
        created_at: new Date().toISOString()
      });
    }
  );
});

app.get('/api/configs', (req, res) => {
  const limit = parseInt(req.query.limit) || 20;
  const offset = parseInt(req.query.offset) || 0;

  db.all(
    'SELECT * FROM configurations ORDER BY created_at DESC LIMIT ? OFFSET ?',
    [limit, offset],
    (err, rows) => {
      if (err) {
        res.status(500).json({ error: err.message });
        return;
      }
      res.json(rows);
    }
  );
});

app.get('/api/config/:id', (req, res) => {
  db.get(
    'SELECT * FROM configurations WHERE id = ?',
    [req.params.id],
    (err, row) => {
      if (err) {
        res.status(500).json({ error: err.message });
        return;
      }
      if (!row) {
        res.status(404).json({ error: '配置不存在' });
        return;
      }
      res.json(row);
    }
  );
});

app.post('/api/snapshot', (req, res) => {
  const { config_id, time_step, simulation_time, shoreline_position, erosion_rate, total_erosion } = req.body;
  
  if (config_id == null || time_step == null || !shoreline_position) {
    return res.status(400).json({ error: '缺少必要参数' });
  }

  db.run(
    'INSERT INTO snapshots (config_id, time_step, simulation_time, shoreline_position, erosion_rate, total_erosion) VALUES (?, ?, ?, ?, ?, ?)',
    [
      config_id, 
      time_step, 
      simulation_time != null ? simulation_time : time_step, 
      JSON.stringify(shoreline_position), 
      erosion_rate || 0, 
      total_erosion || 0
    ],
    function(err) {
      if (err) {
        res.status(500).json({ error: err.message });
        return;
      }
      res.json({ id: this.lastID });
    }
  );
});

app.post('/api/snapshots/batch', (req, res) => {
  const { snapshots } = req.body;
  
  if (!Array.isArray(snapshots) || snapshots.length === 0) {
    return res.status(400).json({ error: '快照数据不能为空' });
  }

  db.serialize(() => {
    const stmt = db.prepare(`
      INSERT INTO snapshots (config_id, time_step, simulation_time, shoreline_position, erosion_rate, total_erosion)
      VALUES (?, ?, ?, ?, ?, ?)
    `);

    snapshots.forEach(snap => {
      stmt.run(
        snap.config_id,
        snap.time_step,
        snap.simulation_time != null ? snap.simulation_time : snap.time_step,
        JSON.stringify(snap.shoreline_position),
        snap.erosion_rate || 0,
        snap.total_erosion || 0
      );
    });

    stmt.finalize((err) => {
      if (err) {
        res.status(500).json({ error: err.message });
        return;
      }
      res.json({ inserted: snapshots.length });
    });
  });
});

app.get('/api/snapshots/:configId', (req, res) => {
  const { configId } = req.params;
  const { start_time, end_time, limit, offset } = req.query;

  let query = `
    SELECT id, config_id, time_step, simulation_time, erosion_rate, total_erosion, created_at
    FROM snapshots 
    WHERE config_id = ?
  `;
  const params = [configId];

  if (start_time != null) {
    query += ' AND simulation_time >= ?';
    params.push(parseFloat(start_time));
  }
  if (end_time != null) {
    query += ' AND simulation_time <= ?';
    params.push(parseFloat(end_time));
  }

  query += ' ORDER BY simulation_time ASC, time_step ASC';

  if (limit != null) {
    query += ' LIMIT ?';
    params.push(parseInt(limit));
    if (offset != null) {
      query += ' OFFSET ?';
      params.push(parseInt(offset));
    }
  }

  db.all(query, params, (err, rows) => {
    if (err) {
      res.status(500).json({ error: err.message });
      return;
    }
    res.json(rows);
  });
});

app.get('/api/snapshots/:configId/detail/:snapshotId', (req, res) => {
  db.get(
    'SELECT * FROM snapshots WHERE config_id = ? AND id = ?',
    [req.params.configId, req.params.snapshotId],
    (err, row) => {
      if (err) {
        res.status(500).json({ error: err.message });
        return;
      }
      if (!row) {
        res.status(404).json({ error: '快照不存在' });
        return;
      }
      res.json({
        ...row,
        shoreline_position: JSON.parse(row.shoreline_position)
      });
    }
  );
});

app.get('/api/snapshots/:configId/stats', (req, res) => {
  const { configId } = req.params;
  
  db.get(
    `SELECT 
      COUNT(*) as total_snapshots,
      MIN(simulation_time) as min_time,
      MAX(simulation_time) as max_time,
      MIN(total_erosion) as min_erosion,
      MAX(total_erosion) as max_erosion,
      AVG(erosion_rate) as avg_erosion_rate
    FROM snapshots 
    WHERE config_id = ?`,
    [configId],
    (err, row) => {
      if (err) {
        res.status(500).json({ error: err.message });
        return;
      }
      res.json(row);
    }
  );
});

app.delete('/api/snapshots/:configId', (req, res) => {
  const { start_time, end_time } = req.query;
  
  let query = 'DELETE FROM snapshots WHERE config_id = ?';
  const params = [req.params.configId];

  if (start_time != null) {
    query += ' AND simulation_time >= ?';
    params.push(parseFloat(start_time));
  }
  if (end_time != null) {
    query += ' AND simulation_time <= ?';
    params.push(parseFloat(end_time));
  }

  db.run(query, params, function(err) {
    if (err) {
      res.status(500).json({ error: err.message });
      return;
    }
    res.json({ deleted: this.changes });
  });
});

app.get('/api/stats', (req, res) => {
  db.serialize(() => {
    db.get('SELECT COUNT(*) as config_count FROM configurations', [], (err1, configRow) => {
      if (err1) {
        res.status(500).json({ error: err1.message });
        return;
      }
      db.get('SELECT COUNT(*) as snapshot_count FROM snapshots', [], (err2, snapRow) => {
        if (err2) {
          res.status(500).json({ error: err2.message });
          return;
        }
        
        const dbStats = fs.statSync(DB_PATH, { throwIfNoEntry: false });
        const dbSize = dbStats ? (dbStats.size / 1024 / 1024).toFixed(2) + ' MB' : 'N/A';
        
        res.json({
          ...configRow,
          ...snapRow,
          db_size: dbSize,
          db_path: DB_PATH
        });
      });
    });
  });
});

app.listen(PORT, () => {
  console.log(`🚀 服务器运行在 http://localhost:${PORT}`);
  console.log(`📊 健康检查: http://localhost:${PORT}/api/health`);
  console.log(`📈 系统统计: http://localhost:${PORT}/api/stats`);
});
