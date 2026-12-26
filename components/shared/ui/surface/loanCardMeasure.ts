/** LoanCard's words: "2 days overdue"; on the day it fell due, "Overdue". */
export function overdueWords(days: number): string {
    if (days <= 0) return 'Overdue';
    return days === 1 ? '1 day overdue' : `${days} days overdue`;
}
