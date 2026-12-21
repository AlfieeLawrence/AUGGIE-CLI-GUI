const Module = require('module');
const orig = Module._load;
const vscodeMock = {
  window: {
    createOutputChannel: () => ({ appendLine() {}, show() {}, dispose() {} }),
    showInformationMessage: async () => undefined,
    showErrorMessage: async () => undefined,
    showWarningMessage: async () => undefined,
    setStatusBarMessage: () => ({ dispose() {} }),
  },
  workspace: {
    getConfiguration: () => ({ get: () => undefined }),
    workspaceFolders: [],
  },
  Uri: { file: (fsPath) => ({ fsPath }), joinPath: (...parts) => ({ fsPath: parts.join('/') }) },
};
Module._load = function (request, parent, isMain) {
  if (request === 'vscode') return vscodeMock;
  return orig.call(this, request, parent, isMain);
};
