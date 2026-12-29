import * as THREE from 'three';

const viewport = document.getElementById('viewport');
const loading = document.getElementById('loading');
const status = document.getElementById('status');
const errorBox = document.getElementById('error');
const edgeButton = document.getElementById('edges');
const sizeX = document.getElementById('size-x');
const sizeY = document.getElementById('size-y');
const sizeZ = document.getElementById('size-z');
const surfaceAreaEl = document.getElementById('surface-area');
const surfaceAreaBtn = document.getElementById('surface-area-btn');
const partWeightEl = document.getElementById('part-weight');
const weightBtn = document.getElementById('weight-btn');
const materialPicker = document.getElementById('material-picker');
const materialTrigger = document.getElementById('material-trigger');
const materialLabel = document.getElementById('material-label');
const materialMenu = document.getElementById('material-menu');
const colorButtons = [...document.querySelectorAll('.color-mode')];

// 启动即预热 OCCT WebAssembly 实例，与宿主通信及文件读取完全并行
let occtInstancePromise = null;
function getOcctInstance() {
  if (!occtInstancePromise) {
    if (typeof occtimportjs !== 'function') {
      return Promise.reject(new Error('OpenCascade 解析器未加载。'));
    }
    occtInstancePromise = occtimportjs({ locateFile: file => './vendor/' + file });
  }
  return occtInstancePromise;
}
if (typeof occtimportjs === 'function') {
  getOcctInstance().catch(() => { occtInstancePromise = null; });
}

// 从下往上的显示顺序（密度单位：g/cm³）
const MATERIALS_BOTTOM_TO_TOP = [
  { id: 'sus304', name: '不锈钢304', density: 7.9, densityLabel: '7.9' },
  { id: 'al6061', name: '铝合金6061', density: 2.7, densityLabel: '2.7' },
  { id: 'copper', name: '紫铜', density: 8.96, densityLabel: '8.96' },
  { id: 'brass', name: '黄铜', density: 8.5, densityLabel: '8.5' },
  { id: 'titanium', name: '钛合金', density: 4.5, densityLabel: '4.5' },
  { id: 'pmma', name: '亚克力PMMA', density: 1.18, densityLabel: '1.18' },
  { id: 'abs', name: '通用ABS', density: 1.05, densityLabel: '1.05' },
  { id: 'pa66', name: '尼龙PA66', density: 1.14, densityLabel: '1.14' },
  { id: 'pvc', name: '硬质PVC', density: 1.4, densityLabel: '1.4' },
  { id: 'pp', name: '聚丙烯PP', density: 0.91, densityLabel: '0.91' }
];

function post(message) {
  if (window.chrome && window.chrome.webview) window.chrome.webview.postMessage(message);
}
function fail(error) {
  const message = error && error.message ? error.message : String(error);
  loading.hidden = true;
  loading.style.display = 'none';
  errorBox.hidden = false;
  errorBox.textContent = '无法预览此 CAD 文件\n\n' + message;
  post('error:' + message);
}
window.onerror = (message, source, line, column, error) => {
  fail(error || new Error(`${message} (${line}:${column})`));
  return true;
};
window.onunhandledrejection = event => fail(event.reason || new Error('未处理的异步错误'));

try {
  const scene = new THREE.Scene();
  scene.background = new THREE.Color(0xeff2f5);

  const camera = new THREE.PerspectiveCamera(38, 1, 0.01, 1000000);
  camera.up.set(0, 0, 1);

  const renderer = new THREE.WebGLRenderer({ antialias: true, powerPreference: 'high-performance' });
  renderer.setPixelRatio(Math.min(devicePixelRatio, 2));
  renderer.outputColorSpace = THREE.SRGBColorSpace;
  renderer.toneMapping = THREE.NoToneMapping;
  renderer.domElement.tabIndex = 0;
  renderer.domElement.setAttribute('aria-label', 'CAD 3D viewport');
  viewport.appendChild(renderer.domElement);

  scene.add(new THREE.HemisphereLight(0xffffff, 0x5d6872, 0.7));
  const keyLight = new THREE.DirectionalLight(0xffffff, 1.35);
  scene.add(keyLight);

  const fillLight = new THREE.DirectionalLight(0xb7d8ff, 0.28);
  scene.add(fillLight);

  // 共享单色材质与边线材质，避免重复着色器编译与内存开销
  const sharedGrayMaterial = new THREE.MeshStandardMaterial({
    color: 0x7a8288,
    metalness: 0.08,
    roughness: 0.7,
    side: THREE.DoubleSide
  });
  const sharedDarkMaterial = new THREE.MeshStandardMaterial({
    color: 0x263d4d,
    metalness: 0.08,
    roughness: 0.7,
    side: THREE.DoubleSide
  });
  const sharedEdgeMaterial = new THREE.LineBasicMaterial({
    color: 0x101820,
    transparent: true,
    opacity: 0.72
  });

  const modelRoot = new THREE.Group();
  scene.add(modelRoot);
  let edgesVisible = true;
  let modelRadius = 1;
  let colorMode = 'gray';
  let originalSize = new THREE.Vector3();
  let modelGeneration = 0;
  let surfaceAreaMm2 = null;
  let volumeMm3 = null;
  let selectedMaterial = null;
  let weightKg = null;
  let areaTimer = null;
  let areaRaf = null;
  let edgeTaskTimer = null;
  let renderScheduled = false;

  const cameraTarget = new THREE.Vector3();
  const raycaster = new THREE.Raycaster();
  const pointer = new THREE.Vector2();
  const worldZAxis = new THREE.Vector3(0, 0, 1);
  const cameraRightAxis = new THREE.Vector3();
  const cameraUpAxis = new THREE.Vector3();
  const drag = { active: false, mode: 'none', x: 0, y: 0 };

  function requestRender() {
    if (renderScheduled) return;
    renderScheduled = true;
    requestAnimationFrame(() => {
      renderScheduled = false;
      renderer.render(scene, camera);
    });
  }

  function resize() {
    const width = Math.max(viewport.clientWidth, 1);
    const height = Math.max(viewport.clientHeight, 1);
    renderer.setSize(width, height, false);
    camera.aspect = width / height;
    camera.updateProjectionMatrix();
    requestRender();
  }
  new ResizeObserver(resize).observe(viewport);

  function fitView(precomputedRadius) {
    modelRoot.position.set(0, 0, 0);
    modelRoot.rotation.set(0, 0, 0);
    modelRoot.scale.setScalar(1);
    let radius = precomputedRadius;
    if (!Number.isFinite(radius) || radius <= 0) {
      const box = new THREE.Box3().setFromObject(modelRoot);
      if (box.isEmpty()) return;
      const sphere = box.getBoundingSphere(new THREE.Sphere());
      radius = sphere.radius;
    }
    modelRadius = Math.max(radius, 0.001);
    const distance = modelRadius / Math.sin(THREE.MathUtils.degToRad(camera.fov / 2)) * 1.25;
    camera.near = Math.max(distance / 10000, 0.0001);
    camera.far = Math.max(distance * 100, 1000);
    cameraTarget.set(0, 0, 0);
    camera.position.copy(new THREE.Vector3(1, -1, 0.8).normalize().multiplyScalar(distance));
    camera.lookAt(cameraTarget);
    camera.updateProjectionMatrix();
    keyLight.position.set(modelRadius * 3.2, modelRadius * -4.0, modelRadius * 6.0);
    fillLight.position.set(modelRadius * -4.0, modelRadius * 2.0, modelRadius * 3.0);
    requestRender();
  }

  function cancelPendingTasks() {
    if (areaRaf !== null) {
      cancelAnimationFrame(areaRaf);
      areaRaf = null;
    }
    if (areaTimer !== null) {
      clearTimeout(areaTimer);
      areaTimer = null;
    }
    if (edgeTaskTimer !== null) {
      clearTimeout(edgeTaskTimer);
      edgeTaskTimer = null;
    }
  }

  function closeMaterialMenu() {
    materialMenu.hidden = true;
    materialTrigger.classList.remove('open');
    materialTrigger.setAttribute('aria-expanded', 'false');
  }

  function openMaterialMenu() {
    materialMenu.hidden = false;
    materialTrigger.classList.add('open');
    materialTrigger.setAttribute('aria-expanded', 'true');
  }

  function resetMetrics() {
    cancelPendingTasks();
    surfaceAreaMm2 = null;
    volumeMm3 = null;
    selectedMaterial = null;
    weightKg = null;
    surfaceAreaEl.textContent = '—';
    surfaceAreaBtn.title = '表面积（含孔洞内壁，打开后异步计算）';
    partWeightEl.textContent = '—';
    weightBtn.title = '零件重量（选择材质后计算）';
    materialLabel.textContent = '选择材质';
    materialTrigger.classList.remove('selected');
    materialTrigger.title = '选择零件材质';
    materialMenu.querySelectorAll('.material-option').forEach(btn => btn.classList.remove('active'));
    closeMaterialMenu();
  }

  function isSharedMaterial(mat) {
    return mat === sharedGrayMaterial || mat === sharedDarkMaterial || mat === sharedEdgeMaterial;
  }

  function disposeMeshMaterials(mesh) {
    const materials = Array.isArray(mesh.material) ? mesh.material : [mesh.material];
    materials.filter(m => m && !isSharedMaterial(m)).forEach(material => material.dispose());
  }

  function disposeModel() {
    modelGeneration++;
    resetMetrics();
    while (modelRoot.children.length) {
      const child = modelRoot.children.pop();
      child.traverse(obj => {
        if (obj.geometry) obj.geometry.dispose();
        if (Array.isArray(obj.material)) {
          obj.material.filter(m => m && !isSharedMaterial(m)).forEach(m => m.dispose());
        } else if (obj.material && !isSharedMaterial(obj.material)) {
          obj.material.dispose();
        }
      });
    }
    originalSize.set(0, 0, 0);
  }

  function makeMaterial(color) {
    return new THREE.MeshStandardMaterial({
      color,
      metalness: 0.08,
      roughness: 0.7,
      side: THREE.DoubleSide
    });
  }

  function colorfulFaceColor(index) {
    // Golden-angle hue spacing keeps adjacent faces visually distinct.
    const hue = (index * 0.61803398875 + 0.03) % 1;
    return new THREE.Color().setHSL(hue, 0.72, index % 2 ? 0.48 : 0.58);
  }

  function applyColorMode(mode) {
    colorMode = mode;
    let faceIndex = 0;
    for (const mesh of modelRoot.children) {
      if (!mesh.isMesh) continue;
      disposeMeshMaterials(mesh);
      mesh.geometry.clearGroups();
      if (mode === 'colorful') {
        const faces = mesh.userData.brepFaces;
        const materials = [];
        for (const face of faces) {
          const materialIndex = materials.length;
          materials.push(makeMaterial(colorfulFaceColor(faceIndex++)));
          mesh.geometry.addGroup(face.first * 3, (face.last - face.first + 1) * 3, materialIndex);
        }
        mesh.material = materials;
      } else {
        mesh.material = mode === 'gray' ? sharedGrayMaterial : sharedDarkMaterial;
      }
    }
    colorButtons.forEach(button => button.classList.toggle('active', button.dataset.mode === mode));
    requestRender();
  }

  function attachEdgeToMesh(mesh) {
    if (mesh.userData.hasEdge) return;
    const edge = new THREE.LineSegments(
      new THREE.EdgesGeometry(mesh.geometry, 28),
      sharedEdgeMaterial
    );
    edge.userData.isEdge = true;
    edge.visible = edgesVisible;
    mesh.add(edge);
    mesh.userData.hasEdge = true;
  }

  function scheduleAsyncEdges(meshes, generation) {
    let index = 0;
    function step() {
      edgeTaskTimer = null;
      if (generation !== modelGeneration) return;
      const start = performance.now();
      while (index < meshes.length && performance.now() - start < 14) {
        attachEdgeToMesh(meshes[index++]);
      }
      requestRender();
      if (index < meshes.length) {
        edgeTaskTimer = setTimeout(step, 0);
      }
    }
    edgeTaskTimer = setTimeout(step, 0);
  }

  function addMesh(meshData, buildEdgeSync) {
    const geometry = new THREE.BufferGeometry();
    geometry.setAttribute('position', new THREE.Float32BufferAttribute(meshData.attributes.position.array, 3));
    if (meshData.attributes.normal && meshData.attributes.normal.array && meshData.attributes.normal.array.length) {
      geometry.setAttribute('normal', new THREE.Float32BufferAttribute(meshData.attributes.normal.array, 3));
    } else geometry.computeVertexNormals();
    geometry.setIndex(meshData.index.array);

    const triangleCount = meshData.index.array.length / 3;
    const faces = meshData.brep_faces && meshData.brep_faces.length
      ? meshData.brep_faces.map(face => ({ first: face.first, last: face.last }))
      : [{ first: 0, last: triangleCount - 1 }];
    const mesh = new THREE.Mesh(geometry, sharedGrayMaterial);
    mesh.name = meshData.name || 'STEP mesh';
    mesh.userData.brepFaces = faces;
    mesh.userData.hasEdge = false;
    if (buildEdgeSync) {
      attachEdgeToMesh(mesh);
    }
    modelRoot.add(mesh);
    return mesh;
  }

  function formatDimension(value) {
    if (!Number.isFinite(value)) return '—';
    if (value >= 1000) return value.toFixed(1);
    if (value >= 10) return value.toFixed(2).replace(/\.00$/, '');
    return value.toFixed(3).replace(/0+$/, '').replace(/\.$/, '');
  }

  function formatAreaCm2(cm2) {
    if (!Number.isFinite(cm2) || cm2 < 0) return '—';
    if (cm2 >= 10000) return cm2.toFixed(0);
    if (cm2 >= 1000) return cm2.toFixed(1);
    if (cm2 >= 10) return cm2.toFixed(2).replace(/\.?0+$/, '');
    if (cm2 === 0) return '0';
    return cm2.toFixed(3).replace(/\.?0+$/, '');
  }

  function formatWeightKg(kg) {
    if (!Number.isFinite(kg) || kg < 0) return '—';
    if (kg === 0) return '0';
    if (kg >= 100) return kg.toFixed(1);
    if (kg >= 1) return kg.toFixed(2).replace(/\.?0+$/, '');
    if (kg >= 0.01) return kg.toFixed(3).replace(/\.?0+$/, '');
    if (kg >= 0.0001) return kg.toFixed(4).replace(/\.?0+$/, '');
    return '<0.0001';
  }

  // 计算全部网格表面积（mm²），天然包含所有孔洞、内腔与倒角内壁
  function computeSurfaceAreaMm2() {
    let totalArea = 0;
    for (const child of modelRoot.children) {
      if (!child.isMesh || !child.geometry) continue;
      const posAttr = child.geometry.attributes.position;
      if (!posAttr) continue;
      const pos = posAttr.array;
      const idxAttr = child.geometry.index;
      if (idxAttr) {
        const idx = idxAttr.array;
        for (let i = 0; i + 2 < idx.length; i += 3) {
          const i0 = idx[i] * 3;
          const i1 = idx[i + 1] * 3;
          const i2 = idx[i + 2] * 3;
          const ax = pos[i1] - pos[i0];
          const ay = pos[i1 + 1] - pos[i0 + 1];
          const az = pos[i1 + 2] - pos[i0 + 2];
          const bx = pos[i2] - pos[i0];
          const by = pos[i2 + 1] - pos[i0 + 1];
          const bz = pos[i2 + 2] - pos[i0 + 2];
          const cx = ay * bz - az * by;
          const cy = az * bx - ax * bz;
          const cz = ax * by - ay * bx;
          totalArea += 0.5 * Math.sqrt(cx * cx + cy * cy + cz * cz);
        }
      } else {
        for (let i = 0; i + 8 < pos.length; i += 9) {
          const ax = pos[i + 3] - pos[i];
          const ay = pos[i + 4] - pos[i + 1];
          const az = pos[i + 5] - pos[i + 2];
          const bx = pos[i + 6] - pos[i];
          const by = pos[i + 7] - pos[i + 1];
          const bz = pos[i + 8] - pos[i + 2];
          const cx = ay * bz - az * by;
          const cy = az * bx - ax * bz;
          const cz = ax * by - ay * bx;
          totalArea += 0.5 * Math.sqrt(cx * cx + cy * cy + cz * cz);
        }
      }
    }
    return totalArea;
  }

  // 有向四面体体积法（mm³），仅在选择材质后按需计算并缓存
  function computeVolumeMm3() {
    let totalVolume = 0;
    for (const child of modelRoot.children) {
      if (!child.isMesh || !child.geometry) continue;
      const posAttr = child.geometry.attributes.position;
      if (!posAttr || posAttr.array.length < 9) continue;
      const pos = posAttr.array;
      const ox = pos[0];
      const oy = pos[1];
      const oz = pos[2];
      let signedVol6 = 0;
      const idxAttr = child.geometry.index;
      if (idxAttr) {
        const idx = idxAttr.array;
        for (let i = 0; i + 2 < idx.length; i += 3) {
          const i0 = idx[i] * 3;
          const i1 = idx[i + 1] * 3;
          const i2 = idx[i + 2] * 3;
          const p0x = pos[i0] - ox, p0y = pos[i0 + 1] - oy, p0z = pos[i0 + 2] - oz;
          const p1x = pos[i1] - ox, p1y = pos[i1 + 1] - oy, p1z = pos[i1 + 2] - oz;
          const p2x = pos[i2] - ox, p2y = pos[i2 + 1] - oy, p2z = pos[i2 + 2] - oz;
          signedVol6 +=
            p0x * (p1y * p2z - p1z * p2y) +
            p0y * (p1z * p2x - p1x * p2z) +
            p0z * (p1x * p2y - p1y * p2x);
        }
      } else {
        for (let i = 0; i + 8 < pos.length; i += 9) {
          const p0x = pos[i] - ox, p0y = pos[i + 1] - oy, p0z = pos[i + 2] - oz;
          const p1x = pos[i + 3] - ox, p1y = pos[i + 4] - oy, p1z = pos[i + 5] - oz;
          const p2x = pos[i + 6] - ox, p2y = pos[i + 7] - oy, p2z = pos[i + 8] - oz;
          signedVol6 +=
            p0x * (p1y * p2z - p1z * p2y) +
            p0y * (p1z * p2x - p1x * p2z) +
            p0z * (p1x * p2y - p1y * p2x);
        }
      }
      totalVolume += Math.abs(signedVol6) / 6;
    }
    return totalVolume;
  }

  function scheduleSurfaceAreaCalculation(generation) {
    surfaceAreaEl.textContent = '…';
    surfaceAreaBtn.title = '正在异步计算表面积…';
    areaRaf = requestAnimationFrame(() => {
      areaRaf = null;
      areaTimer = setTimeout(() => {
        areaTimer = null;
        if (generation !== modelGeneration) return;
        surfaceAreaMm2 = computeSurfaceAreaMm2();
        const areaCm2 = surfaceAreaMm2 / 100;
        surfaceAreaEl.textContent = formatAreaCm2(areaCm2);
        surfaceAreaBtn.title = `表面积：${areaCm2.toFixed(2)} cm²（${Math.round(surfaceAreaMm2)} mm²，含孔洞内壁，点击复制）`;
      }, 0);
    });
  }

  function selectMaterial(material) {
    selectedMaterial = material;
    materialLabel.textContent = material.name;
    materialTrigger.classList.add('selected');
    materialTrigger.title = `${material.name}（密度 ${material.densityLabel} g/cm³）`;
    materialMenu.querySelectorAll('.material-option').forEach(btn => {
      const isActive = btn.dataset.materialId === material.id;
      btn.classList.toggle('active', isActive);
      btn.setAttribute('aria-selected', isActive ? 'true' : 'false');
    });
    closeMaterialMenu();

    if (!modelRoot.children.some(child => child.isMesh)) return;
    if (volumeMm3 === null) {
      volumeMm3 = computeVolumeMm3();
    }
    weightKg = (volumeMm3 * material.density) / 1e6;
    const volumeCm3 = volumeMm3 / 1000;
    partWeightEl.textContent = formatWeightKg(weightKg);
    weightBtn.title = `重量：${weightKg.toFixed(4)} kg（体积 ${volumeCm3.toFixed(2)} cm³ × ${material.densityLabel} g/cm³，点击复制）`;
  }

  function buildMaterialMenu() {
    materialMenu.innerHTML = '';
    const topToBottom = [...MATERIALS_BOTTOM_TO_TOP].reverse();
    for (const mat of topToBottom) {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'material-option';
      btn.setAttribute('role', 'option');
      btn.setAttribute('aria-selected', 'false');
      btn.dataset.materialId = mat.id;

      const nameSpan = document.createElement('span');
      nameSpan.className = 'material-name';
      nameSpan.textContent = mat.name;

      const densitySpan = document.createElement('span');
      densitySpan.className = 'material-density';
      densitySpan.textContent = mat.densityLabel;

      btn.appendChild(nameSpan);
      btn.appendChild(densitySpan);
      btn.addEventListener('click', () => selectMaterial(mat));
      materialMenu.appendChild(btn);
    }
  }
  buildMaterialMenu();

  function copyText(text, buttonEl) {
    if (!text) return;
    const flash = () => {
      buttonEl.classList.add('copied');
      setTimeout(() => buttonEl.classList.remove('copied'), 900);
    };
    if (navigator.clipboard && navigator.clipboard.writeText) {
      navigator.clipboard.writeText(text).then(flash).catch(() => {});
      return;
    }
    try {
      const input = document.createElement('textarea');
      input.value = text;
      input.style.position = 'fixed';
      input.style.opacity = '0';
      document.body.appendChild(input);
      input.select();
      document.execCommand('copy');
      document.body.removeChild(input);
      flash();
    } catch (_) { }
  }

  surfaceAreaBtn.addEventListener('click', () => {
    if (surfaceAreaMm2 === null) return;
    copyText(`${surfaceAreaEl.textContent} cm²`, surfaceAreaBtn);
  });

  weightBtn.addEventListener('click', () => {
    if (weightKg === null) {
      if (materialMenu.hidden) openMaterialMenu();
      return;
    }
    copyText(`${partWeightEl.textContent} kg`, weightBtn);
  });

  materialTrigger.addEventListener('click', event => {
    event.stopPropagation();
    if (materialMenu.hidden) openMaterialMenu();
    else closeMaterialMenu();
  });

  document.addEventListener('click', event => {
    if (!materialMenu.hidden && !materialPicker.contains(event.target)) {
      closeMaterialMenu();
    }
  });

  document.addEventListener('keydown', event => {
    if (event.key === 'Escape' && !materialMenu.hidden) {
      closeMaterialMenu();
      event.stopPropagation();
    }
  });

  function updateDimensions() {
    sizeX.textContent = formatDimension(originalSize.x);
    sizeY.textContent = formatDimension(originalSize.y);
    sizeZ.textContent = formatDimension(originalSize.z);
  }

  function centerModelGeometry() {
    const box = new THREE.Box3().setFromObject(modelRoot);
    originalSize.copy(box.getSize(new THREE.Vector3()));
    updateDimensions();
    const center = box.getCenter(new THREE.Vector3());
    for (const child of modelRoot.children) child.position.sub(center);
    return originalSize.length() * 0.5;
  }

  function pointerHitsModel(event) {
    const rect = renderer.domElement.getBoundingClientRect();
    pointer.x = ((event.clientX - rect.left) / rect.width) * 2 - 1;
    pointer.y = -((event.clientY - rect.top) / rect.height) * 2 + 1;
    raycaster.setFromCamera(pointer, camera);
    return raycaster.intersectObjects(modelRoot.children.filter(child => child.isMesh), true).length > 0;
  }

  // 左滑左转、右滑右转、上滑朝上旋转、下滑朝下旋转
  function rotateModel(dx, dy) {
    modelRoot.rotateOnWorldAxis(worldZAxis, dx * 0.008);
    cameraRightAxis.setFromMatrixColumn(camera.matrixWorld, 0).normalize();
    modelRoot.rotateOnWorldAxis(cameraRightAxis, dy * 0.008);
    requestRender();
  }

  function moveModel(dx, dy) {
    const distance = camera.position.distanceTo(cameraTarget);
    const scale = 2 * distance * Math.tan(THREE.MathUtils.degToRad(camera.fov * 0.5)) / Math.max(viewport.clientHeight, 1);
    cameraRightAxis.setFromMatrixColumn(camera.matrixWorld, 0);
    cameraUpAxis.setFromMatrixColumn(camera.matrixWorld, 1);
    modelRoot.position.addScaledVector(cameraRightAxis, dx * scale).addScaledVector(cameraUpAxis, -dy * scale);
    requestRender();
  }

  function scaleModel(delta) {
    const factor = Math.exp(-delta * 0.0012);
    const next = THREE.MathUtils.clamp(modelRoot.scale.x * factor, 0.03, 40);
    modelRoot.scale.setScalar(next);
    requestRender();
  }

  document.addEventListener('pointerdown', event => {
    if (event.button !== 0 || (event.target.closest && event.target.closest('#toolbar, #model-panel, #author'))) return;
    if (!materialMenu.hidden) closeMaterialMenu();
    renderer.domElement.focus();
    drag.active = true;
    drag.mode = pointerHitsModel(event) ? 'move' : 'rotate';
    drag.x = event.clientX;
    drag.y = event.clientY;
    viewport.classList.add('dragging', drag.mode);
    try { event.target.setPointerCapture(event.pointerId); } catch (_) { }
    event.preventDefault();
    post('input:' + drag.mode);
  }, true);

  document.addEventListener('pointermove', event => {
    if (!drag.active) return;
    const dx = event.clientX - drag.x;
    const dy = event.clientY - drag.y;
    drag.x = event.clientX;
    drag.y = event.clientY;
    if (drag.mode === 'rotate') rotateModel(dx, dy);
    else if (drag.mode === 'move') moveModel(dx, dy);
    event.preventDefault();
  }, true);

  document.addEventListener('pointerup', event => {
    if (!drag.active) return;
    drag.active = false;
    viewport.classList.remove('dragging', 'rotate', 'move');
    drag.mode = 'none';
    event.preventDefault();
  }, true);

  document.addEventListener('wheel', event => {
    if (event.target.closest && event.target.closest('#toolbar, #model-panel, #author')) return;
    scaleModel(event.deltaY);
    event.preventDefault();
    post('input:scale');
  }, { passive: false, capture: true });
  document.addEventListener('contextmenu', event => event.preventDefault(), true);
  document.addEventListener('dragstart', event => event.preventDefault(), true);

  window.getStepViewerState = () => {
    const mesh = modelRoot.children.find(child => child.isMesh);
    const material = mesh && (Array.isArray(mesh.material) ? mesh.material[0] : mesh.material);
    return {
      camera: camera.position.toArray(),
      modelPosition: modelRoot.position.toArray(),
      modelRotation: [modelRoot.rotation.x, modelRoot.rotation.y, modelRoot.rotation.z],
      modelScale: modelRoot.scale.x,
      dragMode: drag.mode,
      background: '#' + scene.background.getHexString(),
      firstMaterial: material ? '#' + material.color.getHexString() : null,
      colorMode,
      dimensions: originalSize.toArray(),
      surfaceAreaCm2: surfaceAreaMm2 === null ? null : surfaceAreaMm2 / 100,
      volumeCm3: volumeMm3 === null ? null : volumeMm3 / 1000,
      selectedMaterial: selectedMaterial ? { name: selectedMaterial.name, density: selectedMaterial.density } : null,
      weightKg,
      materialMenuOpen: !materialMenu.hidden,
      materialCount: mesh ? (Array.isArray(mesh.material) ? mesh.material.length : 1) : 0
    };
  };

  // 按文件体积自适应三角化参数：显著加快大中型 STP/STEP 解析速度，同时保持曲面平滑与 <0.2%~0.5% 几何精度
  function getTessellationParams(byteLength) {
    if (byteLength >= 8 * 1024 * 1024) {
      return {
        linearUnit: 'millimeter',
        linearDeflectionType: 'bounding_box_ratio',
        linearDeflection: 0.004,
        angularDeflection: 0.65
      };
    }
    if (byteLength >= 1.5 * 1024 * 1024) {
      return {
        linearUnit: 'millimeter',
        linearDeflectionType: 'bounding_box_ratio',
        linearDeflection: 0.003,
        angularDeflection: 0.55
      };
    }
    return {
      linearUnit: 'millimeter',
      linearDeflectionType: 'bounding_box_ratio',
      linearDeflection: 0.002,
      angularDeflection: 0.5
    };
  }

  window.loadCadFromUrl = async function (url, fileName, extension) {
    try {
      const ext = String(extension || '').toLowerCase();
      if (!['.stp', '.step', '.igs', '.iges', '.brep'].includes(ext))
        throw new Error(`不支持的 CAD 格式：${ext || '未知'}`);

      status.textContent = '正在读取并初始化模型…';
      const responsePromise = fetch(url, { cache: 'no-store' });
      const occtPromise = getOcctInstance();
      const response = await responsePromise;
      if (!response.ok) throw new Error(`无法读取模型文件（HTTP ${response.status}）。`);
      const [buffer, occt] = await Promise.all([response.arrayBuffer(), occtPromise]);
      const bytes = new Uint8Array(buffer);
      const params = getTessellationParams(bytes.length);

      status.textContent = '正在三角化曲面…';
      let result;
      if (ext === '.stp' || ext === '.step') result = occt.ReadStepFile(bytes, params);
      else if (ext === '.igs' || ext === '.iges') result = occt.ReadIgesFile(bytes, params);
      else if (ext === '.brep') result = occt.ReadBrepFile(bytes, params);

      if (!result.success || !result.meshes || !result.meshes.length)
        throw new Error('OpenCascade 未能从文件中生成可显示的网格。');

      status.textContent = '正在创建三维场景…';
      disposeModel();
      const currentGen = modelGeneration;

      // 估算总三角面数：中小零件直接同步建边线；大型装配体先出实体首帧，下一帧分片补边线
      let totalTriangles = 0;
      for (const m of result.meshes) {
        if (m.index && m.index.array) totalTriangles += m.index.array.length / 3;
      }
      const buildEdgeSync = totalTriangles <= 25000;
      const createdMeshes = result.meshes.map(m => addMesh(m, buildEdgeSync));

      colorMode = 'gray';
      colorButtons.forEach(button => button.classList.toggle('active', button.dataset.mode === 'gray'));
      const approxRadius = centerModelGeometry();
      fitView(approxRadius);
      loading.hidden = true;
      loading.style.display = 'none';
      renderer.render(scene, camera);
      renderer.domElement.focus();
      post('loaded');

      if (!buildEdgeSync) {
        scheduleAsyncEdges(createdMeshes, currentGen);
      }
      scheduleSurfaceAreaCalculation(currentGen);
    } catch (error) { fail(error); }
  };

  document.getElementById('fit').addEventListener('click', () => fitView());
  colorButtons.forEach(button => button.addEventListener('click', () => applyColorMode(button.dataset.mode)));
  edgeButton.addEventListener('click', () => {
    edgesVisible = !edgesVisible;
    edgeButton.classList.toggle('active', edgesVisible);
    modelRoot.traverse(obj => { if (obj.userData.isEdge) obj.visible = edgesVisible; });
    requestRender();
  });

  resize();
  post('ready');
} catch (error) { fail(error); }
