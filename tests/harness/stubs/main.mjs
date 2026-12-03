// Stand-in for resource:///org/gnome/shell/ui/main.js
export const notifications = [];
export function notify(title, text) {
    notifications.push({title, text});
}
