'use strict';

// PM2 config — STRICTLY single instance (SQLite + in-memory rate limiters require 1 process).
module.exports = {
  apps: [
    {
      name: 'sarathidesk',
      script: 'src/server.js',
      instances: 1,
      exec_mode: 'fork',
      autorestart: true,
      max_memory_restart: '512M',
      kill_timeout: 8000,
      env: {
        NODE_ENV: 'production',
      },
    },
  ],
};
