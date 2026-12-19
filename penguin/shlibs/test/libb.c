/* Library B: needs A (its data and functions in B's own initialised data), calls back into the program. */
extern int a_counter;
int a_add(int);
void a_log(int);
int (*a_self(void))(int);
int main_hook(int);
int *b_ptr = &a_counter;
int (*b_fn)(int) = a_add;
__attribute__((constructor)) static void b_init(void) { a_log(2); }
int b_twice(int x) { return 2 * a_add(x); }
int b_same(void) { return b_fn == a_self(); }
int b_call_main(int v) { return main_hook(v); }
