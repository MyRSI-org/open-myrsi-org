import React from 'react';
import SearchRow, { type SearchRowProps } from './SearchRow';

/** A course in the Academy's catalogue: its title, how it is delivered, the kind in the quiet ink. */
export default function CourseRow(props: SearchRowProps) {
    return <SearchRow {...props} body={{ icon: 'fa-graduation-cap', iconTone: 'text-info', tag: { word: 'Course' } }} />;
}
