import "dotenv/config";
import { Command } from "commander";
import http from "http";
import fs from "fs";
import express from "express";
import multer from "multer";
import path from "path";
import swaggerUi from "swagger-ui-express";
import pg from "pg";

const { Pool } = pg;
const pool = new Pool({
  user: process.env.DB_USER,
  host: process.env.DB_HOST,
  database: process.env.DB_NAME,
  password: process.env.DB_PASSWORD,
  port: process.env.DB_PORT,
});

const connectWithRetry = () => {
  pool.connect((err, client, release) => {
    if (err) {
      console.error(
        "Помилка підключення до БД (спроба через 5с):",
        err.message
      );
      setTimeout(connectWithRetry, 5000);
    } else {
      console.log("Успішне підключення до PostgreSQL");
      release();
    }
  });
};

setTimeout(connectWithRetry, 8000);

const program = new Command();
program
  .requiredOption("-h, --host <host>", "server host")
  .requiredOption("-p, --port <port>", "server port")
  .requiredOption("-c, --cache <path>", "path to directory")
  .parse(process.argv);
const options = program.opts();

if (!fs.existsSync(options.cache)) {
  fs.mkdirSync(options.cache, { recursive: true });
}

const app = express();
app.use(express.json());
app.use(express.urlencoded({ extended: true }));
app.use(express.static(path.join(process.cwd(), "public")));

import { swaggerSpec } from "./swagger/swagger.js";
app.use("/docs", swaggerUi.serve, swaggerUi.setup(swaggerSpec));

const storage = multer.diskStorage({
  destination: (req, file, cb) => cb(null, options.cache),
  filename: (req, file, cb) => cb(null, Date.now() + "-" + file.originalname),
});
const upload = multer({ storage });

app.post("/register", upload.single("photo"), async (req, res) => {
  const { inventory_name, description } = req.body;
  if (!inventory_name) {
    return res.status(400).json({ error: "Inventory name is required" });
  }
  const photoFilename = req.file ? req.file.filename : null;
  try {
    const query = `
      INSERT INTO inventory (name, description, photo)
      VALUES ($1, $2, $3)
      RETURNING *
    `;
    const values = [inventory_name, description || "", photoFilename];
    const result = await pool.query(query, values);
    res.status(201).json({ message: "Item created", item: result.rows[0] });
  } catch (error) {
    console.error(error);
    res.status(500).json({ error: "Database error" });
  }
});

app.get("/inventory", async (req, res) => {
  try {
    const result = await pool.query("SELECT * FROM inventory ORDER BY id ASC");
    const items = result.rows.map((i) => ({
      id: i.id,
      name: i.name,
      description: i.description,
      photo_url: i.photo ? `/inventory/${i.id}/photo` : null,
    }));
    res.json(items);
  } catch (error) {
    console.error(error);
    res.status(500).json({ error: "Database error" });
  }
});

app.get("/inventory/:id", async (req, res) => {
  try {
    const result = await pool.query("SELECT * FROM inventory WHERE id = $1", [
      req.params.id,
    ]);
    if (result.rows.length === 0) {
      return res.status(404).json({ error: "Not found" });
    }
    const item = result.rows[0];
    res.json({
      id: item.id,
      name: item.name,
      description: item.description,
      photo_url: item.photo ? `/inventory/${item.id}/photo` : null,
    });
  } catch (error) {
    console.error(error);
    res.status(500).json({ error: "Database error" });
  }
});

app.put("/inventory/:id", async (req, res) => {
  const { name, description } = req.body;
  try {
    const query = `
      UPDATE inventory 
      SET name = COALESCE($1, name), 
          description = COALESCE($2, description)
      WHERE id = $3
      RETURNING *
    `;
    const result = await pool.query(query, [name, description, req.params.id]);
    if (result.rows.length === 0) {
      return res.status(404).json({ error: "Not found" });
    }
    res.json({ message: "Item updated", item: result.rows[0] });
  } catch (error) {
    console.error(error);
    res.status(500).json({ error: "Database error" });
  }
});

app.get("/inventory/:id/photo", async (req, res) => {
  try {
    const result = await pool.query(
      "SELECT photo FROM inventory WHERE id = $1",
      [req.params.id]
    );
    if (result.rows.length === 0 || !result.rows[0].photo) {
      return res.status(404).json({ error: "No photo" });
    }
    const photoFile = result.rows[0].photo;
    res.set("Content-Type", "image/jpeg");
    res.sendFile(path.resolve(options.cache, photoFile));
  } catch (error) {
    console.error(error);
    res.status(500).json({ error: "Database error" });
  }
});

app.put("/inventory/:id/photo", upload.single("photo"), async (req, res) => {
  if (!req.file) {
    return res.status(400).json({ error: "Photo file is required" });
  }
  try {
    const query = `
      UPDATE inventory 
      SET photo = $1
      WHERE id = $2
      RETURNING *
    `;
    const result = await pool.query(query, [req.file.filename, req.params.id]);
    if (result.rows.length === 0) {
      return res.status(404).json({ error: "Not found" });
    }
    res.json({ message: "Photo updated", item: result.rows[0] });
  } catch (error) {
    console.error(error);
    res.status(500).json({ error: "Database error" });
  }
});

app.delete("/inventory/:id", async (req, res) => {
  try {
    const result = await pool.query(
      "DELETE FROM inventory WHERE id = $1 RETURNING id",
      [req.params.id]
    );
    if (result.rows.length === 0) {
      return res.status(404).json({ error: "Not found" });
    }
    res.json({ message: "Item deleted" });
  } catch (error) {
    console.error(error);
    res.status(500).json({ error: "Database error" });
  }
});

app.get("/search", async (req, res) => {
  const id = Number(req.query.id);
  if (!id)
    return res.status(400).json({ error: "ID query parameter is required" });
  try {
    const result = await pool.query("SELECT * FROM inventory WHERE id = $1", [
      id,
    ]);
    if (result.rows.length === 0) {
      return res.status(404).json({ error: "Not Found" });
    }
    const item = result.rows[0];
    res.json({
      id: item.id,
      name: item.name,
      description: item.description,
      photo_url:
        req.query.includePhoto && item.photo
          ? `/inventory/${item.id}/photo`
          : undefined,
    });
  } catch (error) {
    console.error(error);
    res.status(500).json({ error: "Database error" });
  }
});

app.use((req, res) => res.status(405).send("Method Not Allowed"));

http.createServer(app).listen(options.port, options.host, () => {
  console.log(`Server running at http://${options.host}:${options.port}`);
});
