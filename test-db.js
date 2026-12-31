const { testConnection } = require('./database');

testConnection()
  .then(() => process.exit(0))
  .catch((err) => {
    console.error('❌ Erreur DB :', err.message);
    process.exit(1);
  });