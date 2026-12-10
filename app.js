const express = require('express');
const { getCategoryMeta } = require('./controllers/wordCategories');
const { createRoomsRouter } = require('./routes/roomsApi');

const app = express();
app.use(express.static('public'));
app.set('view engine', 'ejs');

app.get('/api/health', (req, res) => {
    res.set('Cache-Control', 'no-store');
    res.json({ ok: true });
});

app.get('/api/word-categories', (req, res) => {
    res.json({ categories: getCategoryMeta() });
});

app.use('/api/rooms', createRoomsRouter({ getIo: () => app.get('io') }));

app.get('/', (req, res) => {
    const roomID = req.query.id;
    res.set('Cache-Control', 'no-cache');
    res.render('index', {
        roomID,
        categoryMeta: getCategoryMeta(),
    });
});

module.exports = app;
