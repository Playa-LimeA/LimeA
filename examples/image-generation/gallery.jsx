import { useEffect, useRef, useState } from 'react';
import { createRoot } from 'react-dom/client';
import { ImageGallery } from 'limea-image-generation-preview';
import 'limea-image-generation-preview/styles.css';
import './demo.css';
import clover from '../../src/ui/default/assets/profile-covers/03-clover-letter.webp';
import train from '../../src/ui/default/assets/profile-covers/02-twilight-train.webp';
import soda from '../../src/ui/default/assets/profile-covers/01-lime-soda.webp';
import hotaru from '../../docs/assets/readme/avatar/hotaru.png';
import playa from '../../docs/assets/readme/avatar/playa.png';

const samples = [
  { name: '三叶草来信', source: clover },
  { name: '暮色列车', source: train },
  { name: '角色头像', source: hotaru },
  { name: '青柠汽水', source: soda },
  { name: '角色肖像', source: playa },
];
const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

// Each item represents one tool call within the same example turn.
function makeItem(id, sample) {
  return { ...sample, id, status: 'generating', ratio: 1 };
}

function Gallery() {
  const [items, setItems] = useState(() => samples.slice(0, 3).map((s, i) => makeItem(i + 1, s)));
  const nextId = useRef(4);
  const fileInput = useRef(null);
  const initialItems = useRef(items);

  function update(id, patch) {
    setItems((previous) => previous.map((item) => (item.id === id ? { ...item, ...patch } : item)));
  }

  async function previewCall(item, simulate) {
    try {
      if (simulate) await wait(1800);
      const image = new Image();
      image.src = item.source;
      await image.decode();
      const ratio = image.naturalWidth / image.naturalHeight;
      if (simulate) {
        update(item.id, { status: 'refining', ratio });
        await wait(700);
      }
      update(item.id, { status: 'complete', ratio });
    } catch {
      update(item.id, { status: 'error' });
    }
  }

  useEffect(() => {
    initialItems.current.forEach((item) => void previewCall(item, item.id === 3));
  }, []);

  function append(sample, simulate) {
    const item = makeItem(nextId.current++, sample);
    setItems((previous) => [...previous, item]);
    void previewCall(item, simulate);
  }

  return (
    <>
      <ImageGallery items={items} initialIndex={2} />
      <div className="preview-controls">
        <button
          type="button"
          onClick={() => append(samples[(nextId.current - 1) % samples.length], true)}
        >
          模拟一次生图
        </button>
        <button type="button" onClick={() => fileInput.current.click()}>
          添加本地图片
        </button>
        <input
          ref={fileInput}
          type="file"
          accept="image/*"
          multiple
          hidden
          onChange={(event) => {
            for (const file of event.target.files) {
              append({ name: file.name, source: URL.createObjectURL(file) }, false);
            }
            event.target.value = '';
          }}
        />
      </div>
    </>
  );
}

const theme = matchMedia('(prefers-color-scheme: dark)');
const applyTheme = () => document.documentElement.classList.toggle('dark', theme.matches);
applyTheme();
theme.addEventListener('change', applyTheme);
createRoot(document.getElementById('gallery')).render(<Gallery />);
