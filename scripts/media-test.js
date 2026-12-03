import { rmSync } from 'node:fs';
import { resolve } from 'node:path';

process.env.SQLITE_PATH = './data/media-test.sqlite';
process.env.REMINDER_SCHEDULER_ENABLED = 'false';
process.env.WEB_SEARCH_ENABLED = 'false';
process.env.LOG_LEVEL = 'error';

const dbPath = resolve(process.cwd(), process.env.SQLITE_PATH);
for (const suffix of ['', '-wal', '-shm']) {
  try {
    rmSync(dbPath + suffix, { force: true });
  } catch {
    // ignore cleanup errors
  }
}

let failures = 0;

function check(name, condition, detail = '') {
  if (condition) {
    console.log(`  PASS  ${name}`);
  } else {
    failures += 1;
    console.log(`  FAIL  ${name}${detail ? ` — ${detail}` : ''}`);
  }
}

function documentPayload({ id, caption, filename, contentType, byteSize, url }) {
  return {
    message: {
      id,
      timestamp: Math.floor(Date.now() / 1000).toString(),
      type: 'document',
      document: { id: 'media_id_1', filename, mime_type: contentType, caption },
      kapso: {
        direction: 'inbound',
        status: 'received',
        has_media: true,
        content: caption ?? filename,
        media_url: url,
        media_data: { url, filename, content_type: contentType, byte_size: byteSize },
      },
    },
    conversation: {
      id: 'conv_media_test',
      phone_number: '+919900000003',
      phone_number_id: 'phone-media-test',
      kapso: { contact_name: 'Media Tester' },
    },
    phone_number_id: 'phone-media-test',
  };
}

async function main() {
  const { getDb, closeDb } = await import('../src/memory/db.js');
  const { runMigrations } = await import('../src/memory/migrate.js');
  const { assessInboundMedia } = await import('../src/whatsapp/media.js');
  const { processIncomingMessage, extractMessageContent } = await import(
    '../src/whatsapp/messageProcessor.js'
  );
  const { buildMediaContext, findLatestInbound, findRecentDocument, findRecentMedia } = await import(
    '../src/agent/mediaContext.js'
  );
  const { downloadMedia } = await import('../src/whatsapp/mediaDownloader.js');

  const db = getDb();
  runMigrations({ db });

  try {
    console.log('\nMedia assessment');
    check('text is not media', assessInboundMedia({ type: 'text' }).isMedia === false);
    check(
      'small PDF is accepted',
      assessInboundMedia({
        type: 'document',
        contentType: 'application/pdf',
        byteSize: 204800,
      }).accepted === true
    );
    check(
      'oversized document is rejected',
      assessInboundMedia({
        type: 'document',
        contentType: 'application/pdf',
        byteSize: 101 * 1024 * 1024,
      }).reason === 'too_large'
    );
    check(
      'oversized image is rejected',
      assessInboundMedia({ type: 'image', contentType: 'image/jpeg', byteSize: 6 * 1024 * 1024 })
        .reason === 'too_large'
    );
    check(
      'invalid size is rejected',
      assessInboundMedia({ type: 'document', byteSize: -1 }).reason === 'invalid_size'
    );
    check(
      'unknown media type is rejected',
      assessInboundMedia({ type: 'sticker', byteSize: 1000 }).reason === 'not_media'
    );

    console.log('\nInbound document storage');
    const payload = documentPayload({
      id: 'wamid.media.test.1',
      caption: 'Quarterly report',
      filename: 'report.pdf',
      contentType: 'application/pdf',
      byteSize: 204800,
      url: 'https://api.kapso.ai/media/report.pdf',
    });

    const summary = processIncomingMessage(payload);
    check('message is stored', summary.stored === true);
    check('media is accepted', summary.media?.accepted === true);
    check('content falls back to caption', extractMessageContent(payload.message) === 'Quarterly report');

    const row = db
      .prepare('SELECT * FROM messages WHERE wa_message_id = ?')
      .get('wamid.media.test.1');
    check('message type is document', row?.type === 'document');
    check('media url is stored', row?.media_url === 'https://api.kapso.ai/media/report.pdf');
    check('media filename is stored', row?.media_filename === 'report.pdf');
    check('media content type is stored', row?.media_content_type === 'application/pdf');
    check('media byte size is stored', row?.media_byte_size === 204800);

    console.log('\nDuplicate and oversized handling');
    const duplicate = processIncomingMessage(payload);
    check('duplicate message is ignored', duplicate.stored === false);
    check(
      'still one row after duplicate',
      db.prepare('SELECT COUNT(*) AS count FROM messages WHERE wa_message_id = ?').get('wamid.media.test.1')
        .count === 1
    );

    const huge = documentPayload({
      id: 'wamid.media.test.2',
      filename: 'huge.pdf',
      contentType: 'application/pdf',
      byteSize: 101 * 1024 * 1024,
      url: 'https://api.kapso.ai/media/huge.pdf',
    });
    const hugeSummary = processIncomingMessage(huge);
    check('oversized media is still recorded', hugeSummary.stored === true);
    check('oversized media is marked rejected', hugeSummary.media?.reason === 'too_large');

    console.log('\nDocument context window');
    const freshRow = {
      id: 900,
      direction: 'inbound',
      type: 'document',
      created_at: new Date().toISOString(),
    };
    check('recent document is selected', findRecentDocument([freshRow])?.id === 900);
    const oldRow = {
      ...freshRow,
      id: 901,
      created_at: new Date(Date.now() - 60 * 60 * 1000).toISOString(),
    };
    check('old document is ignored', findRecentDocument([oldRow]) === null);
    check(
      'latest inbound is found',
      findLatestInbound([{ direction: 'outbound' }, { direction: 'inbound', id: 5 }])?.id === 5
    );

    console.log('\nSafe media download');
    const pdfBytes = Buffer.from('%PDF-1.4\nfake pdf\n');
    const pdfFetch = async () =>
      new Response(pdfBytes, {
        status: 200,
        headers: {
          'content-type': 'application/pdf',
          'content-length': String(pdfBytes.length),
        },
      });

    const downloaded = await downloadMedia({
      url: 'https://example.com/report.pdf',
      maxBytes: 1024 * 1024,
      fetchImpl: pdfFetch,
    });
    check('download returns bytes', downloaded.buffer.length === pdfBytes.length);
    check('download returns content type', downloaded.contentType === 'application/pdf');

    let insecureRejected = false;
    try {
      await downloadMedia({ url: 'http://example.com/report.pdf', fetchImpl: pdfFetch });
    } catch (error) {
      insecureRejected = error.code === 'insecure_url';
    }
    check('insecure URL is rejected', insecureRejected);

    let sizeRejected = false;
    try {
      await downloadMedia({
        url: 'https://example.com/report.pdf',
        maxBytes: 10,
        fetchImpl: pdfFetch,
      });
    } catch (error) {
      sizeRejected = error.code === 'too_large';
    }
    check('download size limit is enforced', sizeRejected);

    console.log('\nDocument context building');
    const pdfRow = {
      id: 902,
      direction: 'inbound',
      type: 'document',
      media_url: 'https://example.com/report.pdf',
      media_filename: 'report.pdf',
      media_content_type: 'application/pdf',
      media_byte_size: pdfBytes.length,
      created_at: new Date().toISOString(),
    };
    const pdfContext = await buildMediaContext({ row: pdfRow, fetchImpl: pdfFetch });
    check('PDF context is built', !pdfContext.error && Boolean(pdfContext.part?.inlineData));
    check(
      'PDF context uses the right MIME type',
      pdfContext.part?.inlineData?.mimeType === 'application/pdf'
    );
    check(
      'PDF context contains base64 data',
      Buffer.from(pdfContext.part.inlineData.data, 'base64')
        .subarray(0, 5)
        .toString('latin1') === '%PDF-'
    );

    const textBytes = Buffer.from('Hello from a text document');
    const textFetch = async () =>
      new Response(textBytes, {
        status: 200,
        headers: {
          'content-type': 'text/plain',
          'content-length': String(textBytes.length),
        },
      });
    const textRow = {
      ...pdfRow,
      id: 903,
      media_url: 'https://example.com/notes.txt',
      media_filename: 'notes.txt',
      media_content_type: 'text/plain',
      media_byte_size: textBytes.length,
    };
    const textContext = await buildMediaContext({ row: textRow, fetchImpl: textFetch });
    check(
      'text context is built',
      textContext.part?.text?.includes('Hello from a text document') === true
    );

    const docxRow = {
      ...pdfRow,
      id: 904,
      media_url: 'https://example.com/file.docx',
      media_filename: 'file.docx',
      media_content_type:
        'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
    };
    const docxContext = await buildMediaContext({ row: docxRow, fetchImpl: pdfFetch });
    check('unsupported document type is rejected', docxContext.error === 'unsupported_type');

    const tooBigRow = { ...pdfRow, id: 905, media_byte_size: 20 * 1024 * 1024 };
    const tooBigContext = await buildMediaContext({ row: tooBigRow, fetchImpl: pdfFetch });
    check('oversized document context is rejected', tooBigContext.error === 'too_large');

    const missingUrlRow = { ...pdfRow, id: 906, media_url: null };
    const missingContext = await buildMediaContext({ row: missingUrlRow, fetchImpl: pdfFetch });
    check('missing media URL is rejected', missingContext.error === 'missing_url');

    console.log('\nImage context building');
    const imageBytes = Buffer.from([0xff, 0xd8, 0xff, 0xd9]);
    const imageFetch = async () =>
      new Response(imageBytes, {
        status: 200,
        headers: {
          'content-type': 'image/jpeg',
          'content-length': String(imageBytes.length),
        },
      });
    const imageRow = {
      ...pdfRow,
      id: 907,
      type: 'image',
      media_url: 'https://example.com/photo.jpg',
      media_filename: 'photo.jpg',
      media_content_type: 'image/jpeg',
      media_byte_size: imageBytes.length,
    };
    const imageContext = await buildMediaContext({ row: imageRow, fetchImpl: imageFetch });
    check('image context is built', !imageContext.error && Boolean(imageContext.part?.inlineData));
    check(
      'image context uses the right MIME type',
      imageContext.part?.inlineData?.mimeType === 'image/jpeg'
    );
    check('recent media selects the image', findRecentMedia([imageRow])?.id === 907);
    check('recent document selection ignores images', findRecentDocument([imageRow]) === null);

    const webpRow = {
      ...imageRow,
      id: 908,
      media_url: 'https://example.com/photo.webp',
      media_content_type: 'image/webp',
    };
    const webpContext = await buildMediaContext({ row: webpRow, fetchImpl: imageFetch });
    check('unsupported image type is rejected', webpContext.error === 'unsupported_type');

    const videoRow = {
      ...imageRow,
      id: 909,
      type: 'video',
      media_url: 'https://example.com/clip.mp4',
      media_content_type: 'video/mp4',
    };
    check('video is not selected as readable media', findRecentMedia([videoRow]) === null);
  } finally {
    closeDb();
    for (const suffix of ['', '-wal', '-shm']) {
      try {
        rmSync(dbPath + suffix, { force: true });
      } catch {
        // ignore cleanup errors
      }
    }
  }
}

main()
  .then(() => {
    console.log(failures === 0 ? '\nAll media tests passed.' : `\n${failures} media test(s) failed.`);
    process.exitCode = failures === 0 ? 0 : 1;
  })
  .catch((error) => {
    console.error('\nTest run crashed:', error);
    process.exitCode = 1;
  });
