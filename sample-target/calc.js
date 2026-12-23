// Sample target: a tiny calculator module with a few intentional safe
// tech-debt smells (var, ==, unneeded else, repeated literal) that the
// crew's local scanner can detect and queue.

function add(a, b) {
  return a + b;
}

var unusedValue = 42;

function double(x) {
  if (add(x, x) == 2 * x) {
    return "same";
  } else {
    return "different";
  }
}

function greeting(name) {
  return "Hello " + name;
}

export { add, double, greeting, unusedValue };
