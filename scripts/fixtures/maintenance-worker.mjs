process.on("message", (task) => {
  process.send({ started: true });
  const end = Date.now() + 500;
  while (Date.now() < end) {
    /* Deliberately block only the fixture child. */
  }
  process.send({ id: task.id, result: task });
});
process.on("disconnect", () => process.exit(0));
