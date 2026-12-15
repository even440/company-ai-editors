/**
 * 表格里的图片（浮动图片、单元格图片）：传给宿主当附件，内容里只记附件编号（Univer 的 UUID 来源），显示时现拼带令牌的地址。
 * - 不按 Univer 默认的 base64 存：几张照片内容就有几十 MB，每次保存都要整份传；
 * - 不存地址：令牌会过期，存下来的地址过几天就打不开了（多维表格的附件同样按编号现拼）。
 */
import { ImageSourceType, ImageUploadStatusType, generateRandomId, type IImageIoServiceParam, type Nullable } from '@univerjs/presets';
import { DRAWING_IMAGE_ALLOW_IMAGE_LIST, ImageIoService } from '@univerjs/preset-sheets-drawing';
import type { EditorClient } from '@cai/bridge';

export class ImageStore extends ImageIoService {
  private left = 0;

  /** onFail：传不上去时提示（Univer 只会在控制台报错，人看到的是点了没反应） */
  constructor(private readonly client: EditorClient, private readonly onFail: () => void) { super(); }

  override setWaitCount(n: number) { this.left = n; super.setWaitCount(n); }
  override getImage(id: string) { return Promise.resolve(/^(https?|data|blob):/i.test(id) ? id : this.client.assetUrl(id)); }

  override async saveImage(file: File): Promise<Nullable<IImageIoServiceParam>> {
    try {
      if (!DRAWING_IMAGE_ALLOW_IMAGE_LIST.includes(file.type)) throw new Error(ImageUploadStatusType.ERROR_IMAGE_TYPE);
      const up = await this.client.upload(file, file.name || 'image.png');
      // base64Cache 只用来量图片大小，给地址就行
      return { imageId: generateRandomId(6), imageSourceType: ImageSourceType.UUID, source: up.id, base64Cache: this.client.assetUrl(up.id), status: ImageUploadStatusType.SUCCUSS };
    } catch (e) {
      this.onFail();
      throw e;
    } finally { this.setWaitCount(this.left - 1); }
  }
}
