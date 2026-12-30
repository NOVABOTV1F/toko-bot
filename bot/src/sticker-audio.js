import { stickerFromVideo, extractVideoAudio } from './media-tools.js';

export async function createStickerAndAudio(input) {
  const sticker = await stickerFromVideo(input);
  try { return { sticker, audio: await extractVideoAudio(input), audioError: '' }; }
  catch (error) { return { sticker, audio: null, audioError: error?.message || 'video mungkin tidak memiliki audio.' }; }
}
