/* ============================================================
 * Papereader · core/pdf-validate.js
 * 文件流完整性校验：文献必须是真的 PDF，而不是 HTML 页面/JSON/乱码。
 * 统一入口，供导入、检索保存、打开文献三处使用。
 * ============================================================ */
(function () {
  'use strict';

  const PdfValidate = {
    bytes(data) {
      if (!data) return null;
      if (data instanceof Uint8Array) return data;
      if (data instanceof ArrayBuffer) return new Uint8Array(data);
      if (ArrayBuffer.isView(data)) return new Uint8Array(data.buffer, data.byteOffset, data.byteLength);
      return null;
    },

    header(data) {
      const bytes = this.bytes(data);
      if (!bytes || bytes.length < 5) return '';
      let out = '';
      for (let i = 0; i < Math.min(5, bytes.length); i++) out += String.fromCharCode(bytes[i]);
      return out;
    },

    isPdf(data) {
      return this.header(data) === '%PDF-';
    },

    kind(data) {
      const bytes = this.bytes(data);
      if (!bytes || !bytes.length) return 'empty';
      if (this.isPdf(bytes)) return 'pdf';
      let head = '';
      for (let i = 0; i < Math.min(512, bytes.length); i++) head += String.fromCharCode(bytes[i]);
      const text = head.replace(/^\uFEFF/, '').trimStart().toLowerCase();
      if (!text) return 'empty';
      if (text.startsWith('<!doctype html') || text.startsWith('<html') || text.includes('<script')) return 'html';
      if (text.startsWith('{') || text.startsWith('[')) return 'json';
      return 'binary';
    },

    describe(data) {
      const kind = this.kind(data);
      if (kind === 'pdf') return '合法 PDF';
      if (kind === 'html') return 'HTML 网页，不是 PDF';
      if (kind === 'json') return 'JSON 响应，不是 PDF';
      if (kind === 'empty') return '空文件';
      return '文件头不是 %PDF-，可能为乱码或非 PDF 文件';
    }
  };

  PR.PdfValidate = PdfValidate;
})();
