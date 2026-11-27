export function mount(container, context) {
  const marker = document.createElement('output');
  const next = document.createElement('button');
  next.textContent = '切换楼层';
  const occupants = document.createElement('div');
  let floor = 1;
  let members = [];
  window.officeInstances ??= [];
  const instance = { context, snapshots: 0 };
  window.officeInstances.push(instance);
  function render() {
    marker.textContent = String(floor);
    marker.dataset.testid = 'fixture-office-floor';
    occupants.replaceChildren();
    for (const member of members) {
      if (member.seatIndex === null || Math.floor(member.seatIndex / 12) + 1 !== floor) continue;
      const button = document.createElement('button');
      button.textContent = member.name;
      button.dataset.activity = member.activity;
      button.onclick = () => void context.openMember(member.characterId);
      occupants.append(button);
    }
  }
  next.onclick = () => {
    floor = floor === 1 ? 2 : 1;
    render();
  };
  const unsubscribe = context.subscribe((snapshot) => {
    instance.snapshots++;
    members = snapshot.members;
    render();
  });
  container.append(marker, next, occupants);
  return unsubscribe;
}
