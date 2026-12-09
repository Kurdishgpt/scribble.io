const express = require('express');
const { getCategoryMeta } = require('./controllers/wordCategories');

const app = express();
app.use(express.static('public'));
app.set('view engine', 'ejs');

app.get('/api/word-categories', (req, res) => {
    res.json({ categories: getCategoryMeta() });
});

app.get('/', (req, res) => {
    const roomID = req.query.id;
    res.render('index', {
        roomID,
        categoryMeta: getCategoryMeta(),
    });
});

module.exports = app;
