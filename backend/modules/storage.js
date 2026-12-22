import fs from 'fs';
import os from 'os';
import path from 'path';
import { appDataDir } from './variables.js';

class SimpleStorage {
  constructor(fileName = 'app-data.json') {
    // Safe path inside the user data folder. The folder may not exist yet on
    // first run (modules are imported before server.js creates it), so it is
    // ensured here.
    fs.mkdirSync(appDataDir, { recursive: true });
    this.filePath = path.join(appDataDir, fileName);
    this.cache = this.loadData();
  }

  loadData() {
    try {
      return fs.existsSync(this.filePath) 
        ? JSON.parse(fs.readFileSync(this.filePath, 'utf-8'))
        : {};
    } catch (error) {
      console.error('Error loading storage:', error);
      return {};
    }
  }

  saveData() {
    try {
      fs.writeFileSync(this.filePath, JSON.stringify(this.cache, null, 2));
    } catch (error) {
      console.error('Error saving storage:', error);
    }
  }

  get(key) {
    return this.cache[key];
  }

  set(key, value) {
    this.cache[key] = value;
    this.saveData();
  }

  delete(key) {
    delete this.cache[key];
    this.saveData();
  }
}

export default SimpleStorage;
