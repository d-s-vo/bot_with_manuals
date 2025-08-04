require('dotenv').config();
const { Telegraf, Markup } = require('telegraf');
const axios = require('axios');
const crypto = require('crypto');

const bot = new Telegraf(process.env.BOT_TOKEN);

const YANDEX_TOKEN = process.env.YANDEX_DISK_TOKEN;
const YANDEX_API_URL = 'https://cloud-api.yandex.net/v1/disk';

console.log('Запуск бота, токен из env:', process.env.BOT_TOKEN ? 'есть' : 'нет');

// Глобальный кеш: id -> { path, type }
const cache = new Map();

// Получение файлов/папок из Яндекс.Диска
async function getYandexDiskItems(path = '/') {
  try {
    const response = await axios.get(`${YANDEX_API_URL}/resources`, {
      params: {
        path,
        limit: 1000,
        sort: '-created'
      },
      headers: {
        Authorization: `OAuth ${YANDEX_TOKEN}`
      }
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

// Генерация клавиатуры с короткими callback_data
async function generateKeyboard(path = '/') {
  try {
    const items = await getYandexDiskItems(path);

    const buttons = items.map(item => {
      // Генерируем уникальный id и сохраняем в кеш
      const id = crypto.randomUUID().slice(0, 12);
      cache.set(id, { path: item.path, type: item.type });

      const icon = item.type === 'folder' ? '📁' : '📄';
      const date = new Date(item.modified).toLocaleDateString();

      // callback_data содержит только короткий id
      return [Markup.button.callback(`${icon} ${item.name} (${date})`, `id|${id}`)];
    });

    function getParentPath(path) {
      if (!path || typeof path !== 'string') return '/';
    
      const [prefix, ...parts] = path.split(':');
      const pathParts = parts.join(':').split('/').filter(Boolean);
      pathParts.pop(); // удалить текущий элемент
    
      const newPath = pathParts.length ? `${prefix}:/${pathParts.join('/')}` : `${prefix}:/`;
      return newPath;
    }
    

    // Кнопка назад, если не корень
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

// Отправка файла пользователю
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

// /start
bot.start(async (ctx) => {
  cache.clear();
  console.log('Получен /start от пользователя', ctx.from.id);
  await ctx.reply('📂 Выберите файл или папку:', await generateKeyboard());
});

// Обработка callback_query
bot.on('callback_query', async (ctx) => {
  try {
    // Мгновенно подтверждаем callback, чтобы избежать таймаута
    await ctx.answerCbQuery();

    const data = ctx.callbackQuery.data;

    if (data === 'refresh') {
      const keyboard = await generateKeyboard();
      await ctx.editMessageReplyMarkup(keyboard.reply_markup);
      return ctx.answerCbQuery('🔄 Список обновлён'); // Можно и без await
    }

    if (data.startsWith('id|')) {
      const id = data.split('|')[1];
      const entry = cache.get(id);

      if (!entry) {
        // Уже ответили на callback, тут можно просто вернуть
        return ctx.answerCbQuery('❌ Истекло время действия кнопки', { show_alert: true });
      }

      const { type, path } = entry;

      if (type === 'folder') {
        const keyboard = await generateKeyboard(path);
        await ctx.editMessageText('📂 Содержимое папки:', {
          reply_markup: keyboard.reply_markup
        });
      } else if (type === 'file') {
        // Загружаем файл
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

console.log('Перед запуском бота');
bot.launch()
  .then(() => console.log('🤖 Бот запущен'))
  .catch(err => console.error('🚨 Ошибка запуска:', err));

process.on('unhandledRejection', (err) => {
  console.error('Unhandled Rejection:', err);
});