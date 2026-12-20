// 相对 Markdown 链接解析工具
// 同时支持浏览器（作为全局函数）与 Node（CommonJS require）环境，便于单元测试。
(function (root, factory) {
  const api = factory();
  if (typeof module === 'object' && module.exports) {
    module.exports = api;
  } else {
    root.isMarkdownLink = api.isMarkdownLink;
    root.resolveDocPath = api.resolveDocPath;
    root.splitDocHref = api.splitDocHref;
  }
}(typeof self !== 'undefined' ? self : this, function () {
  // 判断链接是否指向一个 Markdown 文档（忽略 # 锚点与 ? 查询段）
  function isMarkdownLink(href) {
    if (!href) return false;
    const clean = href.split('#')[0].split('?')[0];
    return /\.(md|markdown|mdx|mmd|mermaid)$/i.test(clean);
  }

  // 把 href 拆成文件路径和 #锚点。?查询只从路径去掉，不进入文件名。
  // 纯锚点（#标题）的 path 为空串，fragment 为标题 id。
  function splitDocHref(href) {
    if (!href) return { path: href, fragment: '' };
    const hash = href.indexOf('#');
    const beforeHash = hash >= 0 ? href.slice(0, hash) : href;
    const fragment = hash >= 0 ? href.slice(hash + 1) : '';
    const q = beforeHash.indexOf('?');
    const path = q >= 0 ? beforeHash.slice(0, q) : beforeHash;
    return { path, fragment };
  }

  // 相对当前文档所在目录，把 href 解析为绝对路径。
  // 处理 ./ 与 ../，并在 Windows 上输出反斜杠、Unix 上保留前导 /。
  // #锚点 与 ?查询 不进入文件名（否则「中文.md#模块」会被当成一个文件）。
  // http(s) / 纯锚点 / mailto / tel 原样返回；盘符与根路径去掉锚点后返回。
  function resolveDocPath(baseFilePath, href) {
    if (!href) return href;
    if (
      href.startsWith('http://') ||
      href.startsWith('https://') ||
      href.startsWith('#') ||
      href.startsWith('mailto:') ||
      href.startsWith('tel:')
    ) {
      return href;
    }
    const target = splitDocHref(href).path;
    if (/^[a-zA-Z]:[\\/]/.test(href) || href.startsWith('/')) {
      return target;
    }
    if (!baseFilePath) return target;

    const lastSep = Math.max(baseFilePath.lastIndexOf('/'), baseFilePath.lastIndexOf('\\'));
    const dir = lastSep > 0 ? baseFilePath.substring(0, lastSep) : '';
    const isUnixAbs = baseFilePath.startsWith('/');
    const sep = (baseFilePath.includes('\\') || dir.includes('\\')) ? '\\' : '/';

    const stack = [];
    if (dir) {
      for (const p of dir.split(/[/\\]/)) {
        if (p) stack.push(p);
      }
    }
    for (const part of target.split(/[/\\]/)) {
      if (part === '' || part === '.') continue;
      if (part === '..') {
        if (stack.length) stack.pop();
        continue;
      }
      stack.push(part);
    }

    let result = stack.join(sep);
    if (isUnixAbs && sep === '/' && !result.startsWith('/')) {
      result = '/' + result;
    }
    return result;
  }

  return { isMarkdownLink, resolveDocPath, splitDocHref };
}));
