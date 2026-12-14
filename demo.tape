# Records assets/demo.gif with charmbracelet/vhs: https://github.com/charmbracelet/vhs
#
#   vhs demo.tape
#
# Record from a home connection, not CI: ad libraries block datacenter IPs.
# Keep the GIF under 2 MB (check with `ls -lh assets/demo.gif`).

Output assets/demo.gif

Require npx

Set Shell "bash"
Set FontSize 16
Set Width 1100
Set Height 600
Set Padding 20
Set Framerate 15
Set TypingSpeed 45ms
Set Theme "Catppuccin Mocha"

Hide
Type "export ADSCOPE_NO_HINTS=1 && clear"
Enter
Show

Type "# Which ad libraries can this machine reach?"
Enter
Type "npx adscope doctor"
Sleep 300ms
Enter
Sleep 6s

Type "clear"
Enter

Type "# Active ads for a keyword, from Meta, Google and LinkedIn"
Enter
Type 'npx adscope search "running shoes" -p meta,google,linkedin -n 5'
Sleep 300ms
Enter
Sleep 18s

Type "clear"
Enter

Type "# Same search, as JSON for scripts and agents"
Enter
Type `npx adscope search "running shoes" -p meta -n 3 | jq -c '{advertiser: .advertiser.name, headline: .creatives[0].headline}'`
Sleep 300ms
Enter
Sleep 10s

Type "clear"
Enter

Type "# Local vs cloud support, with reasons"
Enter
Type "npx adscope platforms"
Sleep 300ms
Enter
Sleep 5s
