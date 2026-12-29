on open location theURL
	try
		set root to paragraph 1 of (read POSIX file (POSIX path of (path to me) & "Contents/Resources/repo-root"))
		set runner to root & "/.claude/skills/news-radar/launcher/run.sh"
		set resultText to do shell script quoted form of runner & " " & quoted form of theURL
		if resultText contains "RELOAD" then my reloadNewsPage()
	on error errMsg
		display alert "news-radar" message errMsg as warning
		my reloadNewsPage()
	end try
	quit
end open location

on reloadNewsPage()
	try
		if application "Google Chrome" is not running then return
		tell application "Google Chrome"
			repeat with w in windows
				repeat with t in tabs of w
					if URL of t contains "news-radar/out/news.html" then reload t
				end repeat
			end repeat
		end tell
	end try
end reloadNewsPage
