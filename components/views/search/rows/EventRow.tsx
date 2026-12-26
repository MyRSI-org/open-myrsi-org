import React from 'react';
import SearchRow, { type SearchRowProps } from './SearchRow';

/** An event (Operations › Events): its title, where and who for, the start as the date; a cancelled one says so in its tone. */
export default function EventRow(props: SearchRowProps) {
    const cancelled = props.hit.status === 'Cancelled';
    return <SearchRow {...props} body={{ icon: 'fa-calendar-day', iconTone: 'text-info', tag: cancelled ? { word: 'Cancelled', status: true } : { word: 'Event' } }} />;
}
