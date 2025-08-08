require('dotenv').config();
const { Telegraf, Markup } = require('telegraf');
const axios = require('axios');
const crypto = require('crypto');
const http = require('http');

const bot = new Telegraf(process.env.BOT_TOKEN);
const YANDEX_TOKEN = process.env.YANDEX_DISK_TOKEN;
const YANDEX_API_URL = 'https://cloud-api.yandex.net/v1/disk';
const PORT = process.env.PORT || 3000;
const PATH = `/bot${process.env.BOT_TOKEN}`;
const DOMAIN = process.env.RENDER_EXTERNAL_URL || `https://${process.env.RENDER_INTERNAL_HOSTNAME}`;

const cache = new Map();

async function getYandexDiskItems(path = '/') {
  try {
    const response = await axios.get(`${YANDEX_API_URL}/resources`, {
      params: { path, limit: 30, sort: '-created' },
      headers: { Authorization: `OAuth ${YANDEX_TOKEN}` }
    });

    return response.data._embedded.items.map(item => ({
      name: item.name,
      path: item.path,
      type: item.type === 'dir' ? 'folder' : 'file',
      modified: item.modified
    }));

  } catch (error) {
    console.error('Ошибка API Яндекс.Диска:', error.response?.data || error.message);
    throw new Error('Не удалось загрузить список файлов');
  }
}

async function generateKeyboard(path = '/') {
  try {
    const items = await getYandexDiskItems(path);

    const buttons = items.map(item => {
      const id = crypto.randomUUID().slice(0, 12);
      cache.set(id, { path: item.path, type: item.type });

      const icon = item.type === 'folder' ? '📁' : '📄';
      const date = new Date(item.modified).toLocaleDateString();
      return [Markup.button.callback(`${icon} ${item.name} (${date})`, `id|${id}`)];
    });

    function getParentPath(path) {
      const [prefix, ...parts] = path.split(':');
      const pathParts = parts.join(':').split('/').filter(Boolean);
      pathParts.pop();
      return pathParts.length ? `${prefix}:/${pathParts.join('/')}` : `${prefix}:/`;
    }

    if (path !== '/') {
      const parentPath = getParentPath(path);
      const id = crypto.randomUUID().slice(0, 12);
      cache.set(id, { path: parentPath, type: 'folder' });
      buttons.push([Markup.button.callback('◀️ Назад', `id|${id}`)]);
    }

    return Markup.inlineKeyboard(buttons);
  } catch (error) {
    console.error('Ошибка генерации клавиатуры:', error);
    return Markup.inlineKeyboard([
      [Markup.button.callback('🔄 Обновить', 'refresh')]
    ]);
  }
}

async function sendFile(ctx, filePath) {
  try {
    const { data } = await axios.get(`${YANDEX_API_URL}/resources/download`, {
      params: { path: filePath },
      headers: { Authorization: `OAuth ${YANDEX_TOKEN}` }
    });

    await ctx.replyWithChatAction('upload_document');
    await ctx.replyWithDocument({
      url: data.href,
      filename: decodeURIComponent(filePath.split('/').pop())
    });
  } catch (error) {
    console.error('Ошибка отправки файла:', error.response?.data || error.message);
    await ctx.reply('❌ Не удалось отправить файл. Попробуйте позже.');
  }
}

bot.start(async (ctx) => {
  cache.clear();
  console.log('Получен /start от пользователя', ctx.from.id);
  await ctx.reply('📂 Выберите файл или папку:', await generateKeyboard());
});

bot.on('callback_query', async (ctx) => {
  try {
    await ctx.answerCbQuery();
    const data = ctx.callbackQuery.data;

    if (data === 'refresh') {
      const keyboard = await generateKeyboard();
      await ctx.editMessageReplyMarkup(keyboard.reply_markup);
      return ctx.answerCbQuery('🔄 Список обновлён');
    }

    if (data.startsWith('id|')) {
      const id = data.split('|')[1];
      const entry = cache.get(id);

      if (!entry) {
        return ctx.answerCbQuery('❌ Истекло время действия кнопки', { show_alert: true });
      }

      const { type, path } = entry;

      if (type === 'folder') {
        await ctx.reply('⏳ Загружаю папку...');
        const keyboard = await generateKeyboard(path);
        await ctx.editMessageText('📂 Содержимое папки:', {
          reply_markup: keyboard.reply_markup
        });
      } else if (type === 'file') {
        await ctx.reply('⏳ Загружаю файл...');
        await ctx.answerCbQuery('⬇️ Загружаем файл...');
        await sendFile(ctx, path);
      }
      return;
    }

    await ctx.answerCbQuery('⚠️ Неизвестное действие', { show_alert: true });

  } catch (error) {
    console.error('Ошибка обработки callback:', error);
    try {
      await ctx.answerCbQuery('⚠️ Произошла ошибка', { show_alert: true });
    } catch {}
  }
});

// Устанавливаем вебхук
bot.telegram.setWebhook(`${DOMAIN}${PATH}`)
  .then(() => console.log(`✅ Вебхук установлен: ${DOMAIN}${PATH}`))
  .catch(err => console.error('❌ Ошибка установки вебхука:', err));

// Запускаем HTTP-сервер
http.createServer((req, res) => {
  if (req.method === 'POST' && req.url === PATH) {
    let body = '';
    req.on('data', chunk => (body += chunk.toString()));
    req.on('end', () => {
      try {
        const update = JSON.parse(body);
        bot.handleUpdate(update);
        res.writeHead(200);
        res.end('OK');
      } catch (e) {
        console.error('Ошибка парсинга запроса:', e);
        res.writeHead(400);
        res.end('Bad request');
      }
    });
  } else {
    res.writeHead(404);
    res.end('Not found');
  }
}).listen(PORT, () => {
  console.log(`🌐 Сервер запущен на порту ${PORT}`);
});

process.on('unhandledRejection', (err) => {
  console.error('Unhandled Rejection:', err);
});