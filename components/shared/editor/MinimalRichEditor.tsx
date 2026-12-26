import React from 'react';
import WikiEditor from '../../views/wiki/WikiEditor';

// What lib/tiptapValidate.ts keeps for it (paragraphs, headings 2 and 3, the two lists, a line break; bold, italic and
// a link) is all its menus offer, so the XSS surface stays as small as the save path's, and nothing it draws is
// stripped on save.
//
// Shape unchanged: the caller passes Tiptap JSON in `content` and receives fresh JSON via `onChange`; callers serialise
// it to a string for their own field.

interface MinimalRichEditorProps {
    content: any;
    editable: boolean;
    onChange?: (json: any) => void;
    placeholder?: string;
}

const LEVELS: ReadonlyArray<2 | 3> = [2, 3];

const MinimalRichEditor: React.FC<MinimalRichEditorProps> = ({ content, editable, onChange, placeholder }) => (
    <div className="minimal-rich-editor">
        <WikiEditor
            profile="minimal"
            content={content}
            editable={editable}
            onChange={onChange}
            placeholder={placeholder || 'Write a brief introduction…'}
            headingLevels={LEVELS}
        />
    </div>
);

export default MinimalRichEditor;
