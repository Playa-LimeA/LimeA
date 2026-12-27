import { createMathPlugin, type MathPlugin } from '@streamdown/math';

interface MathNode {
  type: string;
  tagName?: string;
  properties?: { className?: string[] };
  children?: MathNode[];
}

/** KaTeX 默认绝对定位编号；让编号参与长公式宽度计算，数学解析仍由官方插件完成。 */
function rehypeEquationTags() {
  return (tree: MathNode) => {
    const visit = (node: MathNode): void => {
      if (node.properties?.className?.includes('katex-html') && node.children) {
        const tag = node.children.find((child) =>
          child.properties?.className?.includes('katex-tag'),
        );
        if (tag?.properties?.className) {
          tag.properties.className.push('chat-math-tag');
          node.properties.className.push('chat-math-numbered');
          node.children = [
            {
              type: 'element',
              tagName: 'span',
              properties: { className: ['chat-math-expression'] },
              children: node.children.filter((child) => child !== tag),
            },
            tag,
          ];
          return;
        }
      }
      node.children?.forEach(visit);
    };
    visit(tree);
  };
}

const katex = createMathPlugin({ singleDollarTextMath: true });

export const math: MathPlugin = {
  ...katex,
  rehypePlugin: { plugins: [katex.rehypePlugin, rehypeEquationTags] },
};
