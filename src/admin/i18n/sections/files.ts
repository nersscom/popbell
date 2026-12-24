import type { FileProblem } from '../../../shared/files.ts';

/** Texts of one part of the console. Both languages have the same shape. */
export const filesZh = {
  types: '支持 Word、Excel、PowerPoint、PDF、CSV、图片、Markdown、TXT 和 HTML。',
  waiting: '排队等待读图',
  reading: (done: number, total: number) => (total > 1 ? `正在读图 ${done}/${total}` : '正在读图'),
  readingBody: '模型正在把图片转成文字。读完之前，回答里不会用到它。可以先离开这一页。',
  failed: (reason: string) => `读取失败：${reason}`,
  failedBody: '重新上传同名文件，就会替换这一条。',
  byModel: '由模型读图得到，重要的数字请核对',
  problems: {
    unsupported: '不支持这种文件',
    old_office: '这是旧版 Office 格式。请在 Word、Excel 或 PowerPoint 里另存为 .docx、.xlsx 或 .pptx 再上传',
    mismatch: '文件内容和扩展名不符，打不开。请改成正确的扩展名再上传',
    encrypted: '文件有密码。请去掉密码后再上传',
    damaged: '文件打不开，可能已损坏。用原来的软件打开并另存一份再试',
    too_large: '文件内容太多，读不完。请拆成几个小文件再上传',
    empty: '文件里没有文字',
    image_too_large: '图片太大。请缩小，或存成 JPG、PNG 再上传',
    reader: '读文件的程序没能启动，请稍后再试',
    no_vision: '这是图片或扫描件，还没有接入能读它的模型。管理员在“大模型”里接入以后，再重新上传',
    no_tokens: '今天的备课额度用完了。明天再传；着急的话，管理员可以在“设置”里调高额度',
    queue_full: '还有很多图在排队，等一会儿再传',
    model: '模型没能读出来。请确认它能读图片，再重新上传',
    nothing_seen: '图里没有读到内容',
    interrupted: '读到一半时服务重启了，请重新上传',
    cut: '内容太长，只收录了前面的部分',
    scans_cut: '扫描页太多，只读了前 50 页',
    scans_skipped: '有扫描页没有读。管理员在“大模型”里接入能读图片的模型后，重新上传就能补上',
    blurry: '图片不够清楚，数字没有收录。换一份清楚的再上传',
    pages_missing: '有几页没有读出来。重新上传可以再试一次',
    formulas: '有些公式还没有计算结果。用 Excel 打开并保存一次，再重新上传',
  } as Record<FileProblem, string>,
};

export const filesEn: typeof filesZh = {
  types: 'Works with Word, Excel, PowerPoint, PDF, CSV, images, Markdown, TXT and HTML.',
  waiting: 'Waiting to be read',
  reading: (done, total) => (total > 1 ? `Reading images ${done}/${total}` : 'Reading the image'),
  readingBody:
    'A model is turning the images into text. Answers do not use this document until that is done. You can leave this page.',
  failed: (reason) => `Could not be read: ${reason}`,
  failedBody: 'Upload a file with the same name to replace this entry.',
  byModel: 'read from images by a model, so check the numbers that matter',
  problems: {
    unsupported: 'This kind of file is not supported',
    old_office:
      'This is an old Office format. Save it as .docx, .xlsx or .pptx in Word, Excel or PowerPoint, then upload that',
    mismatch: 'The file content does not match its extension. Correct the extension and upload it again',
    encrypted: 'The file has a password. Remove it and upload the file again',
    damaged:
      'The file cannot be opened, it may be damaged. Save a new copy with the program it was made with',
    too_large: 'There is too much in this file to read. Split it into smaller ones',
    empty: 'The file has no text',
    image_too_large: 'The image is too large. Make it smaller, or save it as JPG or PNG',
    reader: 'The file reader could not be started. Try again later',
    no_vision:
      'This is an image or a scan, and no model that reads images is connected. Upload it again once an owner has connected one under “AI model”',
    no_tokens:
      'Today’s prep token budget is used up. Upload it tomorrow. An owner can also raise the budget in “Settings”',
    queue_full: 'Many images are waiting to be read. Upload this one a little later',
    model: 'The model could not read it. Check that it can read images, then upload it again',
    nothing_seen: 'Nothing to read was found in the image',
    interrupted: 'The server was restarted while reading. Upload it again',
    cut: 'The file is very long, so only the first part was added',
    scans_cut: 'Too many scanned pages, so only the first 50 were read',
    scans_skipped:
      'Scanned pages were left out. Upload it again once an owner has connected a model that reads images under “AI model”',
    blurry: 'The image is not sharp enough, so its numbers were left out. Upload a sharper one',
    pages_missing: 'Some pages could not be read. Upload it again to retry',
    formulas: 'Some formulas have no result yet. Open the file in Excel, save it, and upload it again',
  },
};
