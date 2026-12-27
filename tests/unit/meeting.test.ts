import { expect, it } from "vitest";
import { parseMeeting } from "@/lib/meeting";

it("extracts the Meet link from a Calendar invitation", () => {
  const text = "Google Meet joining info\nVideo call link: https://meet.google.com/abc-defg-hij?authuser=1\nOr dial: +1 555 555 1111";
  expect(parseMeeting(text, "meet")).toEqual({ provider: "meet", url: "https://meet.google.com/abc-defg-hij?authuser=1", passcode: "", meetingId: "" });
  expect(parseMeeting(text, "zoom")).toBeNull();
});

it("keeps the Zoom link, meeting ID and passcode separate", () => {
  const text = "Join Zoom Meeting\nhttps://us02web.zoom.us/j/83512345678?pwd=encodedToken\n\nMeeting ID: 835 1234 5678\nPasscode: 00a!14\nOne tap mobile";
  expect(parseMeeting(text)).toEqual({ provider: "zoom", url: "https://us02web.zoom.us/j/83512345678?pwd=encodedToken", meetingId: "83512345678", passcode: "00a!14" });
  expect(parseMeeting("Join: <https://school.zoom.com/my/teacher>\nMeeting ID: 123 456 789")).toMatchObject({ meetingId: "123456789" });
  expect(parseMeeting("https://zoom.us/j/123456789?pwd=token")).toMatchObject({ passcode: "" });
  expect(parseMeeting(text, "meet")).toBeNull();
});

it.each(["http://zoom.us/j/123456789", "https://zoom.us.evil.example/j/123456789", "https://fakezoom.com/j/123456789",
  "https://meet.google.com@bad.test/abc-defg-hij", "https://meet.google.com.evil.org/abc-defg-hij",
  "https://evil.test@zoom.us/j/123456789", "https://foo.zoom.us:8443/j/123456789", "https://zoom.us/redirect?url=https://zoom.us/j/123456789",
  "https://zoom.us\\@example.org/j/123456789", "https://meet.google.com/new", "https://zoom.us./j/123456789", "https://meet.google.com/"])("rejects %s", url => {
  expect(parseMeeting(url)).toBeNull();
});
