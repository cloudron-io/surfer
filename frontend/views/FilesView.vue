<template>
  <input type="file" ref="upload" style="display: none" multiple/>
  <input type="file" ref="uploadFolder" style="display: none" multiple webkitdirectory directory/>

  <!-- This is re-used and thus global -->
  <InputDialog ref="inputDialog"/>

  <div class="main-container">
    <div class="main-container-body">
      <SplitLayout
        orientation="horizontal"
        :left-width="leftWidthPercent"
        :min-left-width="15"
        :min-right-width="15"
        @update:left-width="onSplitResize"
      >
        <template #left>
          <div class="directory-pane">
            <div class="breadcrumb-bar">
              <Breadcrumb :home="breadcrumbHomeItem" :items="breadcrumbItems"/>
            </div>
            <ProgressBar v-if="busy" mode="indeterminate" :show-label="false" :slim="true" :show-track="false"/>
            <div class="directory-view-wrap">
              <DirectoryView
                ref="directoryView"
                :items="entries"
                :busy="busy"
                :editable="true"
                :show-download="true"
                :multi-download="true"
                :show-size="true"
                :show-modified="true"
                :show-rename="true"
                :show-delete="true"
                :show-new-file="false"
                :show-new-folder="true"
                :show-upload-file="true"
                :show-upload-folder="true"
                :show-cut="true"
                :show-copy="true"
                :show-paste="true"
                :show-select-all="true"
                :show-extract="true"
                :download-handler="onDownload"
                :delete-handler="onDelete"
                :new-folder-handler="openNewFolderDialog"
                :upload-file-handler="onUpload"
                :upload-folder-handler="onUploadFolder"
                :drop-handler="onDrop"
                :drag-scope="deploymentName"
                :drag-payload-handler="dragPayloadHandler"
                :paste-handler="onPaste"
                :extract-handler="onExtract"
                :refresh-handler="refresh"
                :fallback-icon="'/_admin/mime-types/application-x-generic.svg'"
                @selection-changed="onSelectionChanged"
                @item-activated="onEntryOpen"
                @rename-requested="onRenameRequested"
              />
            </div>
          </div>
        </template>
        <template #right>
          <Preview :entry="previewEntry" @edit="openEditor"/>
        </template>
      </SplitLayout>
    </div>
    <div class="main-container-footer" v-show="uploadStatus.busy">
      <div v-show="uploadStatus.uploadListCount">
        <Spinner/> Fetching file information for upload <span class="p-badge">{{ uploadStatus.uploadListCount }}</span>
      </div>
      <div style="margin-right: 10px;" v-show="!uploadStatus.uploadListCount">Uploading {{ uploadStatus.count }} files ({{ Math.round(uploadStatus.done/1000/1000) }}MB / {{ Math.round(uploadStatus.size/1000/1000) }}MB)</div>
      <ProgressBar :value="uploadStatus.percentDone" style="flex-grow: 1;" v-show="!uploadStatus.uploadListCount">{{ uploadStatus.percentDone }}%</ProgressBar>
    </div>
  </div>
  <TextEditor v-if="editorEntry" :entry="editorEntry" :deployment="deploymentName" @close="onEditorClose" @saved="onEditorSaved"/>
</template>

<script setup>

import { ref, reactive, computed, onMounted, inject, watch, defineAsyncComponent } from 'vue';
import { useRoute, useRouter } from 'vue-router';
import { Breadcrumb, DirectoryView, InputDialog, ProgressBar, Spinner, SplitLayout, fetcher, useChangeBroadcast } from '@cloudron/pankow';
import { eachLimit, each } from 'async';
import { sanitize, encode, decode, download, toDirectoryItems, makeCurrentFolderPreviewEntry, publicFileUrl, canEditTextFile, getPreviewPanelWidthVw, setPreviewPanelWidthVw, clampPreviewPanelWidthVw } from '../utils.js';

import Preview from '../components/Preview.vue';

const TextEditor = defineAsyncComponent(function () {
  return import('../components/TextEditor.vue');
});

const logout = inject('logout');
const sites = inject('sites');
const route = useRoute();
const router = useRouter();

const deploymentName = computed(function () {
  if (route.name === 'site' && route.params.name) return String(route.params.name).toLowerCase();
  return 'default';
});

const siteDomain = computed(function () {
  const row = (sites.value || []).find(function (site) { return site.name === deploymentName.value; });
  return row ? row.domain : '';
});

function deployBase() {
  return '/site/' + deploymentName.value;
}

function deployQuery() {
  return { deployment: deploymentName.value };
}

function deploymentOf(entry) {
  const name = entry && typeof entry.deployment === 'string' ? entry.deployment.trim().toLowerCase() : '';
  return name || deploymentName.value;
}

function groupBySource(files) {
  const groups = new Map();
  for (const file of files) {
    const from = deploymentOf(file);
    const list = groups.get(from) || [];
    list.push(file);
    groups.set(from, list);
  }
  return groups;
}

// other admin windows of the same site reload changed folders
const changes = useChangeBroadcast('surfer-changes', deploymentName);

function announcePaths(site, paths) {
  if (site === deploymentName.value) {
    changes.announce(paths);
    return;
  }

  if (typeof BroadcastChannel === 'undefined') return;
  const channel = new BroadcastChannel('surfer-changes');
  channel.postMessage({ scope: site, paths: paths });
  channel.close();
}

changes.onChange(function (paths) {
  if (paths.map(function (p) { return sanitize(p); }).includes(path.value)) refresh();
});

function folderFromRoute() {
  if (route.name !== 'site') return '/';
  const match = route.params.pathMatch;
  const suffix = Array.isArray(match) ? match.join('/') : (match || '');
  return sanitize('/' + decode(suffix));
}

const upload = ref(null);
const uploadFolder = ref(null);
const inputDialog = ref(null);

const busy = ref(true);
const uploadStatus = reactive({
  busy: false,
  count: 0,
  done: 0,
  size: 0,
  percentDone: 0,
  uploadListCount: 0
});
const path = ref('/');
const breadcrumbHomeItem = ref({
  label: '',
  icon: 'fa-solid fa-house',
  route: '#/site/default/',
  action: onHomeCrumb
});
const breadcrumbItems = ref([]);
const entries = ref([]);
const activeEntry = ref({});
const editorEntry = ref(null);
const directoryView = ref(null);
const previewWidthVw = ref(getPreviewPanelWidthVw());
const leftWidthPercent = computed(() => 100 - previewWidthVw.value);

const previewEntry = computed(() => {
  const entry = activeEntry.value.filePath ? activeEntry.value : makeCurrentFolderPreviewEntry(path.value);
  return {
    ...entry,
    deployment: deploymentName.value,
    openUrl: publicFileUrl(siteDomain.value, entry.filePath || '/')
  };
});

function error(header, message) {
  window.pankow.notify({ type: 'danger', text: header + (message ? ': ' + message : '') });
  console.error(header, message);
}

function openPath(folderPath) {
  const next = sanitize(folderPath || '/');
  if (route.name === 'site' && folderFromRoute() === next) {
    loadDirectory(next);
    return;
  }

  const target = deployBase() + (next === '/' ? '/' : next);
  router.push(target).catch(function () {
    loadDirectory(next);
  });
}

function crumbAction(folderPath, event) {
  if (event) event.preventDefault();
  openPath(folderPath);
}

function onHomeCrumb(item, event) {
  crumbAction('/', event);
}

let loadSerial = 0;

async function loadDirectory(folderPath) {
  folderPath = sanitize(folderPath || '/');
  const serial = ++loadSerial;

  busy.value = true;
  activeEntry.value = {};

  try {
    const result = await fetcher.get('/api/files/' + encode(folderPath), deployQuery());
    if (serial !== loadSerial) return;
    if (result.status === 401) return logout();

    busy.value = false;

    entries.value = toDirectoryItems(result.body.entries, folderPath, true, {
      deployment: deploymentName.value,
      domain: siteDomain.value,
      hashPrefix: deployBase()
    });
  } catch (e) {
    if (serial !== loadSerial) return;
    return console.error(e);
  }

  if (serial !== loadSerial) return;

  path.value = folderPath;
  breadcrumbHomeItem.value.route = '#' + deployBase() + '/';
  breadcrumbItems.value = decode(folderPath).split('/').filter(function (e) { return !!e; }).map(function (e, i, a) {
    const itemPath = sanitize('/' + a.slice(0, i).join('/') + '/' + e);
    function action(item, event) {
      crumbAction(itemPath, event);
    }
    return {
      label: e,
      route: '#' + deployBase() + itemPath,
      action: action
    };
  });
}

async function refresh() {
  await loadDirectory(path.value);
}

function uploadFiles(files, targetPath) {
  if (!files || !files.length) return;

  targetPath = targetPath || path.value;

  uploadStatus.busy = true;
  uploadStatus.count = files.length;
  uploadStatus.size = 0;
  uploadStatus.done = 0;
  uploadStatus.percentDone = 0;

  for (let i = 0; i < files.length; ++i) {
    uploadStatus.size += files[i].size;
  }

  eachLimit(files, 10, async (file) => {
    const filePath = encode(sanitize(targetPath + '/' + (file.webkitRelativePath || file.name)));

    const formData = new FormData();
    formData.append('file', file);

    let finishedUploadSize = 0;

    const req = new Promise((resolve, reject) => {
      const xhr = new XMLHttpRequest();
      xhr.withCredentials = true;

      xhr.addEventListener('load', () => {
        resolve({ status: xhr.status, statusText: xhr.statusText });
      });

      xhr.addEventListener('error', () => {
        reject({ status: xhr.status, statusText: xhr.statusText });
      });

      xhr.upload.addEventListener('progress', (event) => {
        if (!(event.target instanceof XMLHttpRequestUpload)) return;

        uploadStatus.done += event.loaded - finishedUploadSize;
        finishedUploadSize = event.loaded;

        const tmp = Math.round(uploadStatus.done / uploadStatus.size * 100);
        uploadStatus.percentDone = tmp > 100 ? 100 : tmp;
      });

      xhr.open('POST', `/api/files${filePath}?deployment=${encodeURIComponent(deploymentName.value)}`);
      xhr.send(formData);
    });

    const result = await req;
    if (result.status === 401) return logout();
    if (result.status !== 201) throw('Error uploading file: ' + result.status);
  }, async (err) => {
    if (err) console.error(err);

    uploadStatus.busy = false;
    uploadStatus.count = 0;
    uploadStatus.size = 0;
    uploadStatus.done = 0;
    uploadStatus.percentDone = 100;

    await refresh();
    changes.announce([targetPath]);
  });
}

function dragPayloadHandler(items) {
  return items.map(function (i) { return { fileName: i.fileName, filePath: i.filePath, isDirectory: !!i.isDirectory }; });
}

// items dragged from another surfer window of the same site (see drag-scope)
function itemsFromDragPayload(payload) {
  if (!Array.isArray(payload)) return null;

  const items = payload.filter(function (i) { return typeof i?.fileName === 'string' && i.fileName && typeof i.filePath === 'string'; });
  return items.length ? items : null;
}

function onDrop(targetItemName, dataTransfer, selectedItems, { payload = null, action = 'move' } = {}) {
  const targetPath = targetItemName ? sanitize(path.value + '/' + targetItemName) : path.value;

  if (payload) selectedItems = itemsFromDragPayload(payload);
  if (selectedItems) return pasteItems(action === 'copy' ? 'copy' : 'cut', selectedItems, targetPath);

  if (!dataTransfer || !dataTransfer.items[0]) return;

  let folderItem;
  try {
    folderItem = dataTransfer.items[0].webkitGetAsEntry();
    if (folderItem.isFile) return uploadFiles(dataTransfer.files, targetPath);
  } catch (e) {
    return uploadFiles(dataTransfer.files, targetPath);
  }

  uploadStatus.busy = true;
  uploadStatus.uploadListCount = 0;

  const fileList = [];
  function traverseFileTree(item, treePath, callback) {
    if (item.isFile) {
      item.file(function (file) {
        fileList.push(file);
        ++uploadStatus.uploadListCount;
        callback();
      });
    } else if (item.isDirectory) {
      const dirReader = item.createReader();
      dirReader.readEntries(function (dirEntries) {
        each(dirEntries, function (dirEntry, cb) {
          traverseFileTree(dirEntry, treePath + item.name + '/', cb);
        }, callback);
      });
    }
  }

  traverseFileTree(folderItem, '', (err) => {
    uploadStatus.busy = false;
    uploadStatus.uploadListCount = 0;

    if (err) return console.error(err);

    uploadFiles(fileList, targetPath);
  });
}

async function openNewFolderDialog() {
  const newFolderName = await inputDialog.value.prompt({
    message: 'New folder name',
    modal: false,
    value: '',
    confirmStyle: 'success',
    confirmLabel: 'Create',
    rejectLabel: 'Cancel',
    rejectStyle: 'secondary'
  });

  if (!newFolderName) return;

  const folderPath = encode(sanitize(path.value + '/' + newFolderName));

  try {
    const result = await fetcher.post(`/api/files${folderPath}`, {}, { directory: true, deployment: deploymentName.value });
    if (result.status === 401) return logout();
    if (result.status === 403) return window.pankow.notify({ type: 'danger', text: 'Folder name not allowed' });
    if (result.status === 409) return window.pankow.notify({ type: 'danger', text: 'Folder already exists' });
    if (result.status !== 201) return window.pankow.notify({ type: 'danger', text: 'Error creating folder: ' + result.status });
  } catch (e) {
    return window.pankow.notify({ type: 'danger', text: e.message });
  }

  changes.announce([path.value]);
  openPath(path.value + '/' + newFolderName);
}

function onUpload() {
  upload.value.value = '';
  upload.value.click();
}

function onUploadFolder() {
  uploadFolder.value.value = '';
  uploadFolder.value.click();
}

async function onDelete(items) {
  if (!Array.isArray(items)) items = [ items ];
  if (!items.length) return;

  const names = items.map(function (e) { return e.fileName; }).join(', ');
  const yes = await inputDialog.value.confirm({
    message: `Really delete ${names}`,
    confirmStyle: 'danger',
    confirmLabel: 'Yes',
    rejectLabel: 'No',
    rejectStyle: 'secondary',
    modal: false
  });

  if (!yes) return;

  for (const entry of items) {
    const filePath = encode(sanitize(path.value + '/' + entry.fileName));

    try {
      const result = await fetcher.del(`/api/files${filePath}`, {}, { recursive: true, deployment: deploymentName.value });
      if (result.status === 401) return logout();
      if (result.status !== 200) return error('Error deleting file');
    } catch (e) {
      return error(e.message);
    }
  }

  await refresh();
  changes.announce([path.value]);
}

function renameSelection(entry) {
  const name = entry.fileName;
  const dot = name.lastIndexOf('.');
  const end = entry.isDirectory || dot <= 0 || dot === name.length - 1 ? name.length : dot;

  return { start: 0, end: end };
}

async function onRenameRequested(entry) {
  const newFileName = await inputDialog.value.prompt({
    message: 'New filename',
    modal: false,
    value: entry.fileName,
    selection: renameSelection(entry),
    confirmStyle: 'success',
    confirmLabel: 'Rename',
    rejectLabel: 'Cancel',
    rejectStyle: 'secondary'
  });

  if (!newFileName || newFileName === entry.fileName) return;

  const filePath = encode(sanitize(path.value + '/' + entry.fileName));
  const newFilePath = sanitize(path.value + '/' + newFileName);

  try {
    const result = await fetcher.put(`/api/files${filePath}`, { newFilePath: newFilePath }, deployQuery());
    if (result.status === 401) return logout();
    if (result.status !== 200) return error('Error renaming file');
  } catch (e) {
    return error(e.message);
  }

  await refresh();
  changes.announce([path.value]);
}

function onDownload(entry) {
  download(entry);
}

async function moveItems(items, targetDir) {
  const dest = deploymentName.value;

  for (const entry of items) {
    const newFilePath = sanitize(targetDir + '/' + entry.fileName);
    const from = deploymentOf(entry);
    const sameSite = from === dest;

    if (sameSite && newFilePath === sanitize(entry.filePath)) continue;
    if (sameSite && entry.isDirectory && (newFilePath + '/').indexOf(sanitize(entry.filePath) + '/') === 0) continue;

    const body = { newFilePath: newFilePath, overwrite: 'rename' };
    if (!sameSite) body.sourceDeployment = from;

    try {
      const result = await fetcher.put(`/api/files${encode(entry.filePath)}`, body, deployQuery());
      if (result.status === 401) return logout();
      if (result.status !== 200) return error('Error moving ' + entry.fileName);
    } catch (e) {
      return error(e.message);
    }
  }

  await refresh();
}

function parentFolder(filePath) {
  return sanitize(sanitize(filePath).split('/').slice(0, -1).join('/') || '/');
}

async function pasteItems(action, files, targetDir) {
  if (action === 'cut') {
    await moveItems(files, targetDir);
    const here = [targetDir];
    for (const [site, entries] of groupBySource(files)) {
      const folders = entries.map(function (f) { return parentFolder(f.filePath); });
      if (site === deploymentName.value) here.push(...folders);
      else announcePaths(site, folders);
    }
    announcePaths(deploymentName.value, here);
    return;
  }

  if (action === 'copy') {
    try {
      for (const [from, entries] of groupBySource(files)) {
        const body = { sources: entries.map(function (f) { return f.filePath; }), destination: targetDir };
        if (from !== deploymentName.value) body.sourceDeployment = from;

        const result = await fetcher.post('/api/copy', body, deployQuery());
        if (result.status === 401) return logout();
        if (result.status !== 201) return error('Error copying files');
      }
    } catch (e) {
      return error(e.message);
    }

    await refresh();
    changes.announce([targetDir]);
  }
}

async function onPaste(action, files, targetItem) {
  const targetDir = targetItem ? sanitize(path.value + '/' + targetItem.name) : path.value;
  await pasteItems(action, files, targetDir);
}

async function onExtract(item) {
  try {
    const result = await fetcher.post('/api/extract', { path: item.filePath }, deployQuery());
    if (result.status === 401) return logout();
    if (result.status !== 200) return error('Error extracting ' + item.fileName);
  } catch (e) {
    return error('Error extracting ' + item.fileName, e.message);
  }

  window.pankow.notify({ type: 'success', text: 'Extracted ' + item.fileName });
  await refresh();
  changes.announce([path.value]);
}

function onEntryOpen(entry) {
  if (entry.isDirectory) {
    openPath(path.value + '/' + entry.fileName);
    return;
  }

  window.open(entry.openUrl || entry.href, '_blank');
}

function openEditor(entry) {
  if (!canEditTextFile(entry)) return;
  editorEntry.value = { ...entry };
}

function installContextMenu() {
  const model = directoryView.value?.contextMenuModel;
  if (!model || model.some(function (item) { return item.id === 'edit'; })) return;

  const openIndex = model.findIndex(function (item) { return item.id === 'open'; });
  if (openIndex === -1) return;

  model.splice(openIndex + 1, 0, {
    id: 'edit',
    label: 'Edit',
    icon: 'fa-solid fa-pen-to-square',
    action: function () {
      openEditor(directoryView.value?.focusItem);
    },
    visible: function () {
      return canEditTextFile(directoryView.value?.focusItem);
    }
  });
}

function onEditorClose() {
  editorEntry.value = null;
}

async function onEditorSaved(entry) {
  const folder = parentFolder(entry.filePath);
  if (folder === path.value) await refresh();
  changes.announce([ folder ]);
}

function onSelectionChanged(selectedEntries) {
  activeEntry.value = selectedEntries[0] || {};
}

function onSplitResize(leftWidth) {
  previewWidthVw.value = clampPreviewPanelWidthVw(100 - leftWidth);
  setPreviewPanelWidthVw(previewWidthVw.value);
}

defineExpose({ onUpload, onUploadFolder, openNewFolderDialog });

watch(function () { return route.fullPath; }, function () {
  if (route.name !== 'site') return;
  loadDirectory(folderFromRoute());
}, { immediate: true });

onMounted(() => {
  installContextMenu();

  window.addEventListener('keyup', (e) => {
    if (e.key === 'Escape' && e.target.classList.length === 0) {
      activeEntry.value = {};
    }
  });

  upload.value.addEventListener('change', () => {
    uploadFiles(upload.value.files || []);
  });

  uploadFolder.value.addEventListener('change', () => {
    uploadFiles(uploadFolder.value.files || []);
  });
});

</script>

<style>

.breadcrumb-bar {
  display: flex;
  flex-shrink: 0;
  gap: 4px;
  padding: 4px 10px;
  align-items: center;
}

.main-container-footer {
  display: flex;
  align-items: center;
}

.directory-pane {
  display: flex;
  flex-direction: column;
  overflow: hidden;
  height: 100%;
}

.directory-view-wrap {
  position: relative;
  flex: 1;
  min-height: 0;
  overflow: hidden;
}

@media (prefers-color-scheme: dark) {
  .main-container-footer {
    background-color: var(--pankow-color-background);
  }
}

</style>
