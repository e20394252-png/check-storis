/**
 * Скачивание файлов Telegram Bot API (для офферов доверенных / прокси в Mini App).
 */

const MAX_BYTES = 4 * 1024 * 1024; // 4 MB — укладываемся в разумный data URL / ответ

export type TgFileMeta = {
  filePath: string;
  fileSize?: number;
};

export async function getTelegramFileMeta(fileId: string): Promise<TgFileMeta | null> {
  const token = process.env.TELEGRAM_BOT_TOKEN;
  if (!token || !fileId) return null;
  const res = await fetch(
    `https://api.telegram.org/bot${token}/getFile?file_id=${encodeURIComponent(fileId)}`,
  );
  const data = await res.json();
  if (!data?.ok || !data.result?.file_path) return null;
  return {
    filePath: data.result.file_path as string,
    fileSize: data.result.file_size as number | undefined,
  };
}

export async function downloadTelegramFile(
  fileId: string,
): Promise<{ buffer: Buffer; mime: string; filePath: string } | null> {
  const token = process.env.TELEGRAM_BOT_TOKEN;
  if (!token) return null;
  const meta = await getTelegramFileMeta(fileId);
  if (!meta) return null;
  if (meta.fileSize != null && meta.fileSize > MAX_BYTES) {
    console.warn('[telegram-file] skip large file', meta.fileSize);
    return null;
  }
  const res = await fetch(`https://api.telegram.org/file/bot${token}/${meta.filePath}`);
  if (!res.ok) return null;
  const ab = await res.arrayBuffer();
  if (ab.byteLength > MAX_BYTES) return null;
  const buffer = Buffer.from(ab);
  const lower = meta.filePath.toLowerCase();
  let mime = 'application/octet-stream';
  if (lower.endsWith('.jpg') || lower.endsWith('.jpeg')) mime = 'image/jpeg';
  else if (lower.endsWith('.png')) mime = 'image/png';
  else if (lower.endsWith('.webp')) mime = 'image/webp';
  else if (lower.endsWith('.gif')) mime = 'image/gif';
  else if (lower.endsWith('.mp4')) mime = 'video/mp4';
  else if (lower.endsWith('.mov')) mime = 'video/quicktime';
  else if (meta.filePath.includes('photos')) mime = 'image/jpeg';
  else if (meta.filePath.includes('videos')) mime = 'video/mp4';
  return { buffer, mime, filePath: meta.filePath };
}

export async function telegramFileToDataUrl(fileId: string): Promise<string | null> {
  const file = await downloadTelegramFile(fileId);
  if (!file) return null;
  if (!file.mime.startsWith('image/')) return null; // в imageUrl кладём только картинки
  return `data:${file.mime};base64,${file.buffer.toString('base64')}`;
}

export async function sendOfferToUser(params: {
  telegramId: bigint | number;
  text?: string | null;
  mediaType?: string | null;
  fileId?: string | null;
  imageDataUrl?: string | null;
  title: string;
  /** Для кнопки web_app → Mini App с ?repost= */
  eventId?: string | null;
}): Promise<boolean> {
  const { bot } = await import('@/lib/bot');
  const { getAppUrl } = await import('@/lib/app-url');
  const chatId = params.telegramId.toString();
  const caption =
    (params.text || params.title || 'Материал для репоста в сторис').slice(0, 900) +
    `\n\n📲 Сделайте репост в сторис и приложите скрин в приложении.`;

  const reply_markup =
    params.eventId
      ? {
          inline_keyboard: [
            [
              {
                text: '📲 Сделать репост',
                web_app: { url: `${getAppUrl()}/?repost=${encodeURIComponent(params.eventId)}` },
              },
            ],
            [
              {
                text: '📱 Открыть приложение',
                web_app: { url: getAppUrl() },
              },
            ],
          ],
        }
      : undefined;

  try {
    if (params.mediaType === 'photo' && params.fileId) {
      await bot.telegram.sendPhoto(chatId, params.fileId, { caption, reply_markup: reply_markup as any });
      return true;
    }
    if (params.mediaType === 'video' && params.fileId) {
      await bot.telegram.sendVideo(chatId, params.fileId, { caption, reply_markup: reply_markup as any });
      return true;
    }
    if (params.imageDataUrl?.startsWith('data:image')) {
      const b64 = params.imageDataUrl.replace(/^data:image\/\w+;base64,/, '');
      await bot.telegram.sendPhoto(
        chatId,
        { source: Buffer.from(b64, 'base64') },
        { caption, reply_markup: reply_markup as any },
      );
      return true;
    }
    await bot.telegram.sendMessage(chatId, caption, { reply_markup: reply_markup as any });
    return true;
  } catch (err) {
    console.error('[telegram-file] sendOfferToUser:', err);
    return false;
  }
}
